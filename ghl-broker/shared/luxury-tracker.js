// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// luxury-tracker.js — the Luxury page's light tracker (Matt, 2026-12-14):
// "Let's just open up Luxury and default to sellers… and then have a separate
// page for builders… For sellers maybe we add a 'Talk to them' dropdown,
// 'Interested'… For builders… something similar but around the disposition
// channel."
//
// One stage per builder, picked by hand from a dropdown, kept in the broker's
// luxury_tracker table, keyed by the id the Builders page uses (a contact id,
// or "entity:<name>" for a builder we only know from public records). The
// stage is Matt's bookkeeping only: nothing reads it to send, schedule or
// price anything. Sellers have their own timeline (shared/seller-leads.js).
//
// Pure, so the broker validates with it and the page groups with it.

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

// Sellers are tracked on their own timeline (shared/seller-leads.js) since
// 2026-12-15; this table holds the builders.
export const TRACKER_SIDES = ["builder"];
export const stagesFor = () => BUILDER_STAGES;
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
  if (!TRACKER_SIDES.includes(side)) throw bad("side must be builder");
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

/**
 * Seller or builder rows, filtered to a stage ("" = every stage but the
 * closed-out ones: Not interested / Not a fit; "all" = everything) and
 * ordered: earlier stages first (new replies on top), then newest.
 */
const CLOSED = { builder: new Set(["pass"]) };
// A builder we're working the disposition with: talking or further, not passed.
export const BUILDER_IN_PLAY = new Set(["talking", "interested", "sent", "working", "bought"]);
export function filterByStage(side, rows, stage = "") {
  const keep = stage === "all" ? () => true
    : stage === "inplay" ? (r) => BUILDER_IN_PLAY.has(r.stage)
    : stage ? (r) => r.stage === stage : (r) => !CLOSED[side].has(r.stage);
  return rows.filter(keep);
}
/** Builders we're working first (furthest along on top), then the rest in the order given. */
export function orderBuilders(rows) {
  const r = (x) => (BUILDER_IN_PLAY.has(x.stage) ? -rank("builder", x.stage) : x.stage === "reach" ? 0 : x.stage === "pass" ? 2 : 1);
  return rows.map((x, i) => [x, i]).sort((a, b) => r(a[0]) - r(b[0]) || a[1] - b[1]).map(([x]) => x);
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
