// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// visual-underwrite.js — the rules for comps a browsing agent (Grok Bot) finds
// by looking at the sold map (2026-12-28). Pure, no I/O: the runner is
// ghl-broker/visual-underwrite.js.
//
// The agent proposes; this decides. A comp the agent keeps still has to pass
// every rule here on the facts it read, a missing fact is never a pass, and
// distance comes from our own geocoder, not from the agent.

import { milesBetween, YEAR_PLACEHOLDER_AT_OR_BEFORE } from "./comp-match.js";
import { calculateOffers } from "./offer-calc.js";
import { acrossBetween, barrierName } from "./same-side.js";
import { addressKey, parseUsAddress } from "./us-address.js";
import { rehabBand } from "./rehab-catalog.js";

export const VISUAL_RULES = { miles: 1, soldDays: 360, sqft: 300, years: 10, lotPct: 50 };
export const VISUAL_MAX_COMPS = 40;
export const VISUAL_DECISIONS = ["keep", "reject", "unsure", "reference_only"];
export const VISUAL_ACTIVE = ["queued", "running", "checking"];
const DAY = 24 * 3600 * 1000;

const num = (v, max = 1e9) => {
  if (v == null || v === "" || typeof v === "boolean") return null;
  const x = Number(String(v).replace(/[$,\s]/g, ""));
  return Number.isFinite(x) && x > 0 && x <= max ? x : null;
};
const text = (v, max) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);
const yearOf = (v) => {
  const y = num(v, 2100);
  return y != null && y > YEAR_PLACEHOLDER_AT_OR_BEFORE ? Math.round(y) : null;
};

const facts = (raw = {}) => ({
  beds: num(raw.beds, 50),
  baths: num(raw.baths, 50),
  sqft: Math.round(num(raw.sqft, 100000) || 0) || null,
  yearBuilt: yearOf(raw.year_built ?? raw.yearBuilt),
  lotSqft: Math.round(num(raw.lot_sqft ?? raw.lotSqft) || 0) || null,
  material: text(raw.material, 120) || null,
  stories: num(raw.stories, 20),
});

export const normalizeSubject = (raw) => facts(raw && typeof raw === "object" ? raw : {});

/**
 * normalizeVisualNumbers({ arv, rehab, rehab_notes, list_price }) → { numbers } | { error }
 *
 * listPrice is there only when the Bot gave one; 0 is "not for sale".
 * The Bot's value fixed up and repair cost. Either may be missing (null). A
 * number too small to be dollars ("450" for 450k) is refused, never guessed at.
 */
export function normalizeVisualNumbers(raw = {}) {
  const given = (v) => v != null && v !== "";
  const arv = given(raw.arv) ? Math.round(num(raw.arv, 50e6) || 0) : null;
  const zero = given(raw.rehab) && Number(String(raw.rehab).replace(/[$,\s]/g, "")) === 0;
  const rehab = !given(raw.rehab) ? null : zero ? 0 : Math.round(num(raw.rehab, 20e6) || 0) || NaN;
  if (arv !== null && arv < 20000) return { error: "arv must be whole dollars, like 450000" };
  if (rehab !== null && !(rehab === 0 || rehab >= 500)) return { error: "rehab must be whole dollars, like 60000 (0 only if it needs no work)" };
  const list = !given(raw.list_price) ? null : Number(String(raw.list_price).replace(/[$,\s]/g, "")) === 0 ? 0 : Math.round(num(raw.list_price, 50e6) || 0) || NaN;
  if (list !== null && !(list === 0 || list >= 20000)) return { error: "list_price must be whole dollars, like 450000 (0 only if the house isn't for sale)" };
  return { numbers: { arv, rehab, notes: text(raw.rehab_notes, 600), ...(list === null ? {} : { listPrice: list }) } };
}

const LISTED_RX = /\b(?:listed|pending|list(?:ing)? price|asking)\b((?:(?!\$|\. ).){0,30})\$\s?(\d[\d,]*(?:\.\d+)?)\s?([km])?\b/i;
const NOT_A_PRICE = /\b(?:sold|rent|zestimate|worth|valued?|fixer|cut from)\b/i;
const OFF_MARKET_RX = /(?:^|[.;:]\s*)(?:(?:it'?s|(?:the )?(?:house|home|subject) is|currently)\s+)?(?:off[\s-]market|not (?:currently |now )?(?:listed|for sale|on the market))\b(?!\s+(?:comps?|sales?)\b)/i;
/**
 * listingOf(numbers) → { price } | { offMarket: true } | {} when nobody said
 *
 * What the house is listed for: the Bot's list price, or for a run from before it was asked, what its notes say.
 */
export function listingOf(g) {
  if (g?.listPrice > 0) return { price: g.listPrice };
  if (g?.listPrice === 0 || OFF_MARKET_RX.test(g?.notes || "")) return { offMarket: true };
  const m = String(g?.notes || "").match(LISTED_RX);
  if (!m || NOT_A_PRICE.test(m[1])) return {};
  const price = Math.round(Number(m[2].replace(/,/g, "")) * ({ k: 1000, m: 1e6 }[(m[3] || "").toLowerCase()] || 1));
  return price >= 20000 ? { price } : {};
}

export const MIN_SIZE_REHAB = 60000;
/**
 * withSizeRehab(numbers, subject) → numbers
 *
 * An ARV with no repair number gets the top of Matt's medium band for the size, never under $60k
 * (2026-12-29, the same rule Bricked's missing repairs get). No ARV or no size: as it came.
 */
export function withSizeRehab(n, subject) {
  const band = n?.arv > 0 && n.rehab == null ? rehabBand(subject?.sqft) : null;
  if (!band) return n;
  const notes = `Grok gave no repair number. This is the app's medium rehab for ${subject.sqft.toLocaleString("en-US")} sqft; nobody has seen the condition. ${n.notes || ""}`.trim();
  return { ...n, rehab: Math.max(MIN_SIZE_REHAB, band.medium[1]), notes, rehabFrom: "size" };
}

/**
 * liftRehab(numbers, settings) → numbers
 *
 * Grok prices only what the photos show: 425 Sunnyhill came back at $70k and Matt puts it near
 * $100k (2026-12-29). With grokOffers.rehabPlus set, its repairs go up by that percent, to the
 * nearest $500, and never under $60k. `said` keeps what Grok gave. Unset: as it came.
 */
export function liftRehab(n, settings) {
  const plus = Number(settings?.grokOffers?.rehabPlus) || 0;
  if (!(plus > 0) || n?.rehab == null) return n;
  return { ...n, rehab: Math.max(MIN_SIZE_REHAB, Math.round((n.rehab * (1 + plus / 100)) / 500) * 500), said: n.rehab };
}

/** The offer the saved formula gives on those numbers, or null without both. The Bot never sets the offer. */
export function visualOffer({ address = "", arv = null, rehab = null, askingPrice = 0, settings = {} } = {}) {
  if (!(arv > 0) || rehab == null) return null;
  return Math.round(calculateOffers({ address, arv, repairs: rehab, askingPrice }, settings || {}).offers.cash.amount);
}

// A real calendar day, or "": "2026-02-31" is not one.
const dayOf = (v) => {
  const s = String(v || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return "";
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : "";
};

// A listing link on zillow.com itself, or null.
const zillowUrl = (v) => {
  try {
    const u = new URL(String(v || ""));
    return u.protocol === "https:" && ["www.zillow.com", "zillow.com"].includes(u.hostname) && !u.username ? u.href.slice(0, 500) : null;
  } catch { return null; }
};

/** normalizeVisualComp(raw) → { comp } | { error } — the shape the Comps pane speaks. */
export function normalizeVisualComp(raw = {}) {
  const address = text(raw.address, 200);
  if (!parseUsAddress(address).houseNo) return { error: "address needs a house number, street, city and state" };
  const decision = String(raw.decision || "");
  if (!VISUAL_DECISIONS.includes(decision)) return { error: `decision must be one of ${VISUAL_DECISIONS.join(", ")}` };
  const reason = text(raw.reason, 400);
  if (decision === "keep" && !goodReason(reason)) return { error: "reason must name a fact you can see on the listing or the map" };
  const url = zillowUrl(raw.url);
  const zpid = text(raw.zpid, 32).replace(/\D/g, "") || url?.match(/(\d+)_zpid/)?.[1] || null;
  return {
    comp: {
      address, url, zpid, decision, reason,
      ...facts(raw),
      price: Math.round(num(raw.sold_price ?? raw.price) || 0) || null,
      saleDate: dayOf(raw.sold_date ?? raw.saleDate),
      description: text(raw.notes, 600) || null,
    },
  };
}

const VAGUE = /^(it )?(looks?|seems?|is|very)?\s*(similar|comparable|the same|good|close|a (good )?match|good comp)( (home|house|comp|property|to (the )?subject))?[.! ]*$/i;
export const goodReason = (r) => text(r, 400).length >= 10 && !VAGUE.test(text(r, 400));

/**
 * checkVisualComp({ subject, comp, point, compPoint, lines, now })
 *   → { decision: "passed"|"rejected"|"review"|"reference_only", checks, distance }
 *
 * checks: [{ key, ok, detail }] with ok null where a fact is missing. Lot and
 * material may be missing and are only noted, because listings often leave them out; any
 * other gap sends the comp to a person. A `note` check (material) never decides.
 * `lines` is bigBarrierLines; null = the map couldn't be read.
 */
export function checkVisualComp({ subject = {}, comp = {}, point = null, compPoint = null, lines = null, now = Date.now(), rules = VISUAL_RULES }) {
  const checks = [];
  const add = (key, ok, detail, optional = false) => checks.push({ key, ok, detail, ...(optional ? { optional: true } : {}) });
  const both = (a, b, fn) => (a == null || b == null ? null : fn(a, b));

  const distance = milesBetween(point, compPoint);
  add("distance", distance == null ? null : distance <= rules.miles, distance == null ? "couldn't place it on the map" : `${distance.toFixed(2)} mi away`);

  const sold = comp.saleDate ? Date.parse(`${comp.saleDate}T00:00:00Z`) : NaN;
  const days = Number.isFinite(sold) ? Math.floor((now - sold) / DAY) : null;
  add("sold", days == null ? null : days >= -1 && days <= rules.soldDays, days == null ? "sold date missing" : days < -1 ? "sold date is in the future" : `sold ${days} days ago`);
  add("price", comp.price ? true : null, comp.price ? "price read" : "sold price missing");
  for (const k of ["beds", "baths"]) {
    add(k, both(subject[k], comp[k], (a, b) => a === b), `${comp[k] ?? "?"} vs ${subject[k] ?? "?"} ${k}`);
  }
  add("sqft", both(subject.sqft, comp.sqft, (a, b) => Math.abs(a - b) <= rules.sqft), `${comp.sqft ?? "?"} vs ${subject.sqft ?? "?"} sqft`);
  add("year", both(subject.yearBuilt, comp.yearBuilt, (a, b) => Math.abs(a - b) <= rules.years), `built ${comp.yearBuilt ?? "?"} vs ${subject.yearBuilt ?? "?"}`);
  add("lot", both(subject.lotSqft, comp.lotSqft, (a, b) => Math.abs(a - b) / a <= rules.lotPct / 100), `${comp.lotSqft ?? "?"} vs ${subject.lotSqft ?? "?"} sqft lot`, true);
  const mat = (v) => String(v).toLowerCase().replace(/[^a-z]+/g, " ").trim();
  add("material", both(subject.material, comp.material, (a, b) => mat(a) === mat(b)), `${comp.material ?? "?"} vs ${subject.material ?? "?"}`, true);
  checks[checks.length - 1].note = true; // different siding is worth saying, never a reason to drop a comp (Matt, 2026-12-29)
  const across = lines && point && compPoint ? acrossBetween(point, compPoint, lines) : null;
  add("side", across ? !across.length : null, !across ? "couldn't check what's between them" : across.length ? `across ${across.map(barrierName).join(", ")}` : "same side");

  const failed = checks.some((c) => c.ok === false && !c.note);
  const gaps = checks.some((c) => c.ok === null && !c.optional);
  const decision = comp.decision === "reference_only" ? "reference_only"
    : comp.decision === "reject" || failed ? "rejected"
    : comp.decision !== "keep" || gaps ? "review"
    : "passed";
  return { decision, checks, distance };
}

// The same house sent twice is one comp, as last sent.
export function latestComps(comps = []) {
  const byHouse = new Map();
  for (const c of comps) byHouse.set(addressKey(c.address), c);
  return [...byHouse.values()];
}

/** The job's own verdict: done only when a comp passed, the map was looked over, and nothing waits on a person. */
export function visualVerdict({ comps = [], mapViews = 0 }) {
  const count = (d) => comps.filter((c) => c.verdict === d).length;
  const counts = { passed: count("passed"), review: count("review"), rejected: count("rejected"), reference: count("reference_only") };
  const why = [
    !counts.passed && "no comp passed every rule",
    counts.review && `${counts.review} comp${counts.review === 1 ? " needs" : "s need"} a look`,
    !(mapViews >= 4) && "too few map views to cover the area",
  ].filter(Boolean);
  return { status: why.length ? "review" : "done", reason: why.join("; "), counts };
}

/** One line for the Comps pane. */
export function visualLine(job) {
  if (!job) return "";
  const c = job.counts || {};
  switch (job.status) {
    case "queued": case "running": return "Visual comps: looking at the map now";
    case "checking": return "Visual comps: checking what came back";
    case "blocked": return "Visual comps: a site blocked the browser, so it stopped";
    case "timed_out": return "Visual comps: nothing came back in time";
    case "failed": return `Visual comps: didn't run${job.reason ? ` (${job.reason})` : ""}`;
    default: return `Visual comps: ${c.passed || 0} passed, ${c.review || 0} to look at, ${c.rejected || 0} rejected${c.reference ? `, ${c.reference} remodeled` : ""}. No screenshot proof.`;
  }
}
