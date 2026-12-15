// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// luxury-tracker.js — the Luxury page's light tracker (Matt, 2026-12-14):
// "Let's just open up Luxury and default to sellers… and then have a separate
// page for builders… For sellers maybe we add a 'Talk to them' dropdown,
// 'Interested'… For builders… something similar but around the disposition
// channel."
//
// One stage per person, picked by hand from a dropdown, kept in the broker's
// luxury_tracker table. A seller is keyed by their GHL contact id; a builder
// by the same id the Builders page uses (a contact id, or "entity:<name>" for
// a builder we only know from public records). The stage is Matt's
// bookkeeping only: nothing reads it to send, schedule or price anything.
//
// Pure, so the broker validates with it and the page groups with it.

import { effectiveStatus } from "./offer-status.js";

export const SELLER_STAGES = [
  { key: "new", label: "New", hint: "answered us or has a draft, not sorted yet" },
  { key: "talk", label: "Talk to them", hint: "call or text them next" },
  { key: "talking", label: "Talking", hint: "in conversation" },
  { key: "interested", label: "Interested", hint: "open to selling" },
  { key: "offer", label: "Offer out", hint: "we gave them a number" },
  { key: "contract", label: "Under contract", hint: "" },
  { key: "later", label: "Follow up later", hint: "not now, maybe later" },
  { key: "dead", label: "Not interested", hint: "said no or went quiet for good" },
];

export const BUILDER_STAGES = [
  { key: "new", label: "Not contacted", hint: "" },
  { key: "reach", label: "Reach out", hint: "call or text them next" },
  { key: "talking", label: "Talking", hint: "in conversation" },
  { key: "interested", label: "Wants lots", hint: "told us what they buy" },
  { key: "sent", label: "Sent a lot", hint: "we sent them a deal" },
  { key: "working", label: "Working a deal", hint: "looking at or under contract on one of ours" },
  { key: "bought", label: "Bought from us", hint: "" },
  { key: "pass", label: "Not a fit", hint: "" },
];

export const TRACKER_SIDES = ["seller", "builder"];
export const stagesFor = (side) => (side === "builder" ? BUILDER_STAGES : SELLER_STAGES);
export const stageLabel = (side, key) => stagesFor(side).find((s) => s.key === key)?.label || "";
const rank = (side, key) => {
  const i = stagesFor(side).findIndex((s) => s.key === key);
  return i < 0 ? 0 : i;
};

const NOTE_MAX = 500;
const KEY_MAX = 200;
const clean = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/**
 * normalizeTrackerEntry(side, key, body) → { side, key, stage, note, label } or
 * throws an error with http 400. `label` is the name and street the page saw
 * when the stage was set, so a seller who falls off the answered list (60
 * days, 50 newest) or a builder whose record is gone still shows by name.
 */
export function normalizeTrackerEntry(side, key, body = {}) {
  const bad = (msg) => Object.assign(new Error(msg), { http: 400 });
  if (!TRACKER_SIDES.includes(side)) throw bad("side must be seller or builder");
  const k = String(key ?? "").trim();
  if (!k || k.length > KEY_MAX) throw bad("a contact key is required");
  const stage = String(body.stage ?? "new");
  if (!stagesFor(side).some((s) => s.key === stage)) throw bad(`unknown ${side} stage`);
  const label = {
    name: clean(body.label?.name, 120),
    street: clean(body.label?.street, 160),
  };
  return { side, key: k, stage, note: clean(body.note, NOTE_MAX), label };
}

// Before Matt picks a stage, the offers say where a seller is: one accepted
// is under contract, one out is an offer out, and a seller whose every offer
// died (they passed, we passed, gone) and who hasn't answered us is closed.
const OUT = new Set(["sent", "no_response", "countered"]);
const DONE = new Set(["passed", "we_passed", "unavailable"]);
function unstagedSeller(r) {
  const live = r.offers.filter((o) => !o.retired);
  const st = live.map(effectiveStatus);
  if (st.includes("accepted")) return "contract";
  if (st.some((s) => OUT.has(s))) return "offer";
  if (!r.answeredAt && r.offers.length && r.offers.every((o) => DONE.has(effectiveStatus(o)) || o.retired)) return "dead";
  return "new";
}

/**
 * sellerRows({ owners, offers, tracker }) → one row per seller, by contact:
 *   owners   GET /api/lot-finder/answered owners (answered, no lot offer yet)
 *   offers   the Luxury lane's offers
 *   tracker  the seller side of luxury_tracker
 * Each row: { key, contactId, name, street, said, answeredAt, replies,
 * offers[], stage, staged, note, at }. `staged` is false when nobody has
 * picked a stage yet: the row's stage is read off its offers (unstagedSeller)
 * until Matt picks one.
 */
export function sellerRows({ owners = [], offers = [], tracker = [] } = {}) {
  const rows = new Map();
  const row = (contactId) => {
    if (!rows.has(contactId)) rows.set(contactId, { key: contactId, contactId, name: "", street: "", said: null,
      answeredAt: "", replies: 0, offers: [], stage: "new", staged: false, note: "", at: "" });
    return rows.get(contactId);
  };
  for (const o of owners) {
    if (!o?.contactId) continue;
    const r = row(o.contactId);
    Object.assign(r, { name: o.name || r.name, street: o.street || r.street, said: o.said || null,
      answeredAt: o.at || "", replies: o.replies || 0 });
  }
  for (const o of offers) {
    const id = o?.contactId || (o?.id ? "offer:" + o.id : "");
    if (!id) continue;
    const r = row(id);
    if (!o.contactId) r.contactId = "";
    r.offers.push(o);
    r.name = r.name || o.contactName || "";
    r.street = r.street || String(o.address || "").split(",")[0];
  }
  for (const t of tracker) {
    if (!t?.key) continue;
    const r = row(t.key);
    r.stage = stagesFor("seller").some((s) => s.key === t.stage) ? t.stage : "new";
    r.staged = true;
    r.note = t.note || "";
    r.name = r.name || t.label?.name || "";
    r.street = r.street || t.label?.street || "";
    r.trackedAt = t.updatedAt || "";
  }
  for (const r of rows.values()) {
    if (!r.staged) r.stage = unstagedSeller(r);
    const offerAt = r.offers.map((o) => o.statusAt || o.updatedAt || o.createdAt || "").sort().pop() || "";
    r.at = [r.answeredAt, offerAt, r.trackedAt || ""].sort().pop();
  }
  return [...rows.values()];
}

/**
 * Seller or builder rows, filtered to a stage ("" = every stage but the
 * closed-out ones: Not interested / Not a fit; "all" = everything) and
 * ordered: earlier stages first (new replies on top), then newest.
 */
const CLOSED = { seller: new Set(["dead"]), builder: new Set(["pass"]) };
// A builder we're working the disposition with: talking or further, not passed.
export const BUILDER_IN_PLAY = new Set(["talking", "interested", "sent", "working", "bought"]);
export function filterByStage(side, rows, stage = "") {
  const keep = stage === "all" ? () => true
    : stage === "inplay" ? (r) => BUILDER_IN_PLAY.has(r.stage)
    : stage ? (r) => r.stage === stage : (r) => !CLOSED[side].has(r.stage);
  return rows.filter(keep);
}
export function orderSellers(rows) {
  return [...rows].sort((a, b) => rank("seller", a.stage) - rank("seller", b.stage) || String(b.at).localeCompare(String(a.at)));
}

/** stageCounts(side, rows) → { [stageKey]: n, open: n, inplay: n, all: n } for the chips. */
export function stageCounts(side, rows) {
  const counts = { all: rows.length, open: 0, inplay: 0 };
  for (const s of stagesFor(side)) counts[s.key] = 0;
  for (const r of rows) {
    counts[r.stage] = (counts[r.stage] || 0) + 1;
    if (!CLOSED[side].has(r.stage)) counts.open++;
    if (BUILDER_IN_PLAY.has(r.stage)) counts.inplay++;
  }
  return counts;
}

/** trackerIndex(rows) → Map key → entry, for the Builders page's lookups. */
export const trackerIndex = (rows = []) => new Map(rows.filter((t) => t?.key).map((t) => [t.key, t]));
