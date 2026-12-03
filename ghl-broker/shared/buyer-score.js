// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// buyer-score.js — how good a buyer is, and how good a buyer is FOR THIS DEAL.
//
// Two numbers, both 0–100, both explained part by part so the page can show
// why someone ranks where they do:
//
//   scoreBuyer   — standing on its own: are they actively buying (financed
//                  properties), do they engage when we send them something
//                  (replied, opened the dataroom, evaluated, committed), and
//                  can we reach and place them (phone, buy box, market).
//                  Tier falls out of it: VIP / Active / Cold.
//
//   rankForDeal  — against one deal: do they buy where it is, at its price,
//                  recently, the kind of project it is — weighted by tier.
//                  Only where they buy decides who gets it (pickDealBuyers);
//                  the rest is the order they're texted in.
//
// Pure. The broker feeds it the timeline; the page only reads the result.

import { siteDealbreakers } from "./site-check.js";
import { regionFor, citySlug, areaVerdict } from "./dispo-regions.js";
import { TALK_EVENT_TYPES, isTalkEvent } from "./talked-to.js";
import { matchBuybox, ownWords, ownWordsRefuse } from "./buybox.js";
import { isBlockedBuyer } from "./buyer-pulse.js";
import { laneBuilder, LANE_BUILDER_WHY } from "./luxury-buyers.js";
import { sameStreet } from "./us-address.js";
import { normalizeAsset, buyerTypeFit, goesToBuilders, LUXURY_LANE } from "./asset-type.js";

export const TIERS = { vip: "VIP", active: "Active", cold: "Cold" };
// VIP: committed on a deal before, or scores at least this. Active: 40+, or replied in the last 3 months.
export const VIP_SCORE = 65;
export const ACTIVE_SCORE = 40;

const DAY = 86400000;
const monthsAgo = (iso, now) => {
  const t = Date.parse(iso || "");
  return Number.isFinite(t) ? (now - t) / (30.44 * DAY) : null;
};

/**
 * scoreBuyer({ flips, markets, buybox, phone, lastRepliedAt, engagement }, { now }) → { score, tier, parts, reasons }
 *
 * `engagement`: { blasts, viewed, evaluating, committed, passed, lastEngagedAt } counts off the timeline.
 */
export function scoreBuyer(i = {}, { now = Date.now() } = {}) {
  const f = i.flips || null;
  const e = i.engagement || {};
  const reasons = [];

  // Activity — are they buying right now, and how much.
  let activity = 0;
  const m = monthsAgo(f?.lastAt, now);
  if (m != null) {
    activity += m <= 6 ? 20 : m <= 12 ? 14 : m <= 24 ? 7 : 2;
    reasons.push(m <= 6 ? "bought in the last 6 months" : m <= 12 ? "bought this year" : "bought before");
  }
  if (f?.count) activity += Math.min(f.count, 5) * 3;
  activity = Math.min(activity, 35);

  // Engagement — what they did when we sent them something.
  let engagement = 0;
  if (e.committed) { engagement += 25; reasons.push("committed on a deal"); }
  if (i.lastRepliedAt) { engagement += 15; reasons.push("has replied"); }
  if (e.viewed) { engagement += Math.min(e.viewed, 3) * 6; reasons.push("opened a dataroom"); }
  if (e.evaluating) engagement += 8;
  if (e.passed) engagement += 3; // a reasoned no is still a conversation
  // Ghosting: blasted three or more times and never a word back.
  const ghost = (e.blasts || 0) >= 3 && !i.lastRepliedAt && !e.viewed && !e.committed;
  if (ghost) { engagement -= 10; reasons.push(`no response to ${e.blasts} blasts`); }
  engagement = Math.max(-10, Math.min(engagement, 45));

  // Reachable and placeable.
  let reach = 0;
  if (i.phone) reach += 8;
  const b = i.buybox || {};
  if (b.areas?.length || b.priceMin != null || b.priceMax != null || b.propertyTypes?.length || b.rehabAppetite) reach += 7;
  if (i.markets?.cities?.length || i.markets?.regions?.length) reach += 5;

  const score = Math.max(0, Math.min(100, Math.round(activity + engagement + reach)));
  const recentReply = monthsAgo(i.lastRepliedAt, now);
  const tier = e.committed || score >= VIP_SCORE ? "vip"
    : score >= ACTIVE_SCORE || (recentReply != null && recentReply <= 3) ? "active"
    : "cold";
  return { score, tier, parts: { activity, engagement, reach }, reasons, ghost };
}

/**
 * dealTarget({ address, city, priceMin, priceMax, rehabAppetite, asset }) → the deal as rankForDeal reads it
 *
 * `asset` is the kind of house (shared/asset-type.js). A mobile home is its
 * own strategy, so a buyer tagged dispo-type-mobile-home reads as one.
 */
export function dealTarget({ city = "", zip = "", state = "", priceMin = null, priceMax = null, rehabAppetite = null, propertyTypes = [], lotMin = null, asset = null, site = [], island = false, onMarket = false } = {}) {
  const slug = citySlug(city);
  const mid = priceMin != null && priceMax != null ? (priceMin + priceMax) / 2 : priceMax ?? priceMin ?? null;
  const kind = normalizeAsset(asset);
  // Land, and a luxury teardown lot, are a builder's (shared/asset-type.js goesToBuilders).
  const strategy = kind?.type === "manufactured" ? "mobile-home" : goesToBuilders(kind) || rehabAppetite === "full_gut" ? "new-construction" : "flip";
  const st = String(state || "").trim().toUpperCase();
  return { city: slug, zip: /^\d{5}$/.test(String(zip || "")) ? String(zip) : "", state: st, region: slug ? regionFor(city, st || "WA") : null, price: mid, strategy, asset: kind,
    // A house to fix (a kind that isn't land, or a rehab number on it), land,
    // or null when nothing says which. "no rehabs" refuses only the first.
    // A full gut abstains: it's the house read as a builder's (the strategy
    // above), and it may come down, so "land and teardowns, no rehabs" or
    // "ground-up only" doesn't take a builder off it.
    rehabDeal: goesToBuilders(kind) ? false : rehabAppetite === "full_gut" ? null : kind || rehabAppetite ? true : null,
    // What the buy box can rule in or out beyond place and price.
    box: { propertyTypes: propertyTypes || [], rehabAppetite: rehabAppetite || null, lotMin: lotMin ?? null },
    // What a buyer's own dealbreakers can refuse (buyerDealbreakers): the
    // street flags (shared/site-check.js), a ferry-only island, a house on the MLS.
    site: Array.isArray(site) ? site : [], island: Boolean(island), onMarket: Boolean(onMarket) };
}

/**
 * buyerDealbreakers(exclusions) → { site: string[], island, offMarketOnly, noRehabs, groundUpOnly, notBuying }
 *
 * What a buyer told us they won't take, read off their saved "must-haves /
 * dealbreakers" (the buybox `exclusions` text). 2026-10-02: eight buyers had
 * saved a street rule ("no busy streets", "no arterials with yellow lines",
 * "no properties near Aurora"), eleven "no islands / no Vashon", one "off-
 * market only" — and were still sent the house that broke it. The field is
 * their dealbreakers, so a bare "busy streets" or "Vashon Island (too far)"
 * counts as a no. 2026-11-09: "no rehabs", "ground-up only" and "not buying
 * right now" too (shared/buybox.js ownWords).
 */
export function buyerDealbreakers(exclusions = "") {
  const raw = String(Array.isArray(exclusions) ? exclusions.join("; ") : exclusions || "");
  const t = raw.toLowerCase();
  const site = new Set(siteDealbreakers(t));
  if (/busy (st|street|rd|road)s?\b|arterials?\b|yellow lines?|double yellow|main roads?\b|aurora/.test(t)) site.add("busy_road");
  if (/(proximity to|near|next to|backs? (up )?(to|onto))( the)? commercial|commercial (district|area|zone|strip)/.test(t)) site.add("backs_commercial");
  if (/\brail(road| line)?s?\b|train tracks?/.test(t)) site.add("railroad");
  return {
    site: [...site],
    island: /\b(islands?|vashon|ferry)\b/.test(t),
    offMarketOnly: /off[- ]market only|no on[- ]market|not on[- ]market|nothing (from|on) the mls|no mls/.test(t),
    ...ownWords(raw),
  };
}
const SITE_NO = { busy_road: "busy streets", backs_commercial: "commercial next door", railroad: "rail lines" };
// Why a builder-only buyer isn't sent a fixer (rankForDeal).
export const BUILDS_ONLY = "they build: lots and teardowns only";

/** isManufacturedTarget(target) → true for a mobile home deal, whose waves go by who buys them, not by city. */
export const isManufacturedTarget = (t) => t?.asset?.type === "manufactured";
/** isLandTarget(target) → true for land, whose waves go to the buyers who build. */
export const isLandTarget = (t) => goesToBuilders(t?.asset);
// A luxury teardown lot: its buyers are called, never mass-texted (Matt, 2026-12-03).
export const isLuxuryTarget = (t) => normalizeAsset(t?.asset)?.lane === LUXURY_LANE;

// A buyer spoken for elsewhere (committed or soft-committed on another live
// deal). A buyer only weighing another deal is NOT: the hottest buyers are
// the ones to show the next deal (2026-09-29). Rows from before carry only
// `onLiveDeal`, which is read the old way.
const spokenFor = (i) => (i.spokenFor !== undefined ? Boolean(i.spokenFor) : Boolean(i.onLiveDeal));

/**
 * rankForDeal(buyer, target) → { score, parts, reasons }
 *
 * `buyer` carries markets, flips, buybox and its own scoreBuyer result (`tier`).
 */
export function rankForDeal(i = {}, t = {}, { now = Date.now() } = {}) {
  const mk = i.markets || { cities: [], regions: [], types: [] };
  const b = i.buybox || {};
  const reasons = [];

  // Location — do they buy where this is. `areaFit` is whether the deal goes
  // to them (pickDealBuyers, Matt 2026-10-21): they bought in this city (a
  // city tag, or a financed purchase there), or told us they buy in its city,
  // zip, neighbourhood or region ("South King", "North Seattle"). A region
  // tag off a borrower list is a loan somewhere in eighteen cities: it ranks,
  // it doesn't send.
  //
  // Their own words come first (2026-11-09): when every area they named is
  // a place we can read and none of them holds this deal, a city tag doesn't
  // send it ("West Seattle" never gets Green Lake), and "not Seattle" keeps
  // them off a Seattle deal altogether. A phrase we can't place abstains.
  let location = 0, areaFit = null;
  const rawAreas = (b.areas || []).map((a) => String(a || "").trim()).filter(Boolean);
  const said = areaVerdict(String(b.areasRaw || "").trim() || rawAreas, t);
  const boughtCities = [...(mk.cities || []), ...(i.flips?.cities || [])];
  const boughtHere = Boolean(t.city && boughtCities.includes(t.city));
  const SAID = { zip: ["said_zip", 35, "buys in this zip"], neighborhood: ["said_neighborhood", 35, "buys in this part of town"], city: ["said_city", 35, "buys in this city"], region: ["said_region", 22, "buys in this region"], state: ["said_region", 22, "buys in this state"] };
  const refused = said.refused ? `they said ${said.refused.charAt(0).toLowerCase()}${said.refused.slice(1)}` : null;
  if (refused) { /* a dealbreaker, below */ }
  else if (said.elsewhere) reasons.push(`their areas are elsewhere (${said.elsewhereLabels.slice(0, 3).join(", ")})`);
  else if (boughtHere) { location = 35; areaFit = "bought_city"; reasons.push("bought in this city"); }
  else if (said.fit) { const [fit, pts, why] = SAID[said.fit.kind] || SAID.city; location = pts; areaFit = fit; reasons.push(why); }
  else if (t.region && mk.regions.includes(t.region)) { location = 22; reasons.push("bought in this region"); }

  // Price — does the deal sit where they spend. A buy box band wins; failing
  // that, their largest loan (loans run below price, so the band is generous).
  let price = 0, priceOut = false;
  if (t.price) {
    if (b.priceMin != null || b.priceMax != null) {
      const lo = b.priceMin ?? 0, hi = b.priceMax ?? Infinity;
      if (t.price >= lo * 0.9 && t.price <= hi * 1.1) { price = 20; reasons.push("inside their price band"); }
      else { priceOut = true; reasons.push("outside their price band"); }
    } else if (i.flips?.largest) {
      const r = t.price / i.flips.largest;
      if (r >= 0.4 && r <= 1.6) { price = 20; reasons.push("in their price range"); }
      else if (r >= 0.25 && r <= 2.5) price = 8;
    }
  }

  // Recency.
  const m = monthsAgo(i.flips?.lastAt, now);
  const recency = m == null ? 0 : m <= 6 ? 15 : m <= 12 ? 10 : m <= 24 ? 5 : 0;

  // Who they are to us.
  const tierPts = i.tier === "vip" ? 20 : i.tier === "active" ? 12 : 3;
  if (i.tier === "vip") reasons.push("VIP");

  // The kind of project.
  let strategy = 0;
  if (mk.types?.includes(t.strategy)) { strategy = 10; if (t.strategy !== "mobile-home") reasons.push(t.strategy === "flip" ? "flips" : "builds"); }
  else if (mk.types?.length) strategy = 3;

  // The kind of house (shared/asset-type.js). A mobile home goes to the
  // buyers who told us they buy them — 1510 Maple Lane went to twenty-five
  // Kent flippers instead (2026-10-01). A stated no ("no park homes",
  // "mobile homes only") keeps them off it altogether (pickDealBuyers).
  const fit = buyerTypeFit(i, t.asset);
  let type = 0;
  if (fit.refuses) { type = -30; reasons.push(`won't take it (${fit.reason})`); }
  else if (fit.wants && (t.asset?.type === "manufactured" || goesToBuilders(t.asset))) { type = 30; reasons.push(fit.reason); }
  // Whether we know where they buy at all — a mobile home buyer with no area
  // on file is still a buyer; one whose areas are all elsewhere is not.
  const areaKnown = Boolean(mk.cities?.length || mk.regions?.length || rawAreas.length);

  // Their buy box on the rest — the kind of house, how much work, the lot.
  // A documented fit earns a little; a documented contradiction costs a lot
  // (a mismatched blast is what teaches a buyer to ignore us).
  let box = 0;
  const q = t.box || {};
  if (q.propertyTypes?.length || q.rehabAppetite || q.lotMin != null) {
    const m = matchBuybox(b, q);
    if (m.missed.length) { box = -20; reasons.push(`their buy box rules it out (${m.missed.join(", ")})`); }
    else if (m.matched.length) { box = 10; reasons.push("fits their buy box"); }
  }

  // Their own dealbreakers against what this house is (buyerDealbreakers).
  // Never sent: a buyer who told us no is not a buyer for this one.
  // A place they said no to ("not Seattle") is one too.
  const breakers = buyerDealbreakers(b.exclusions);
  const siteHit = (t.site || []).filter((k) => breakers.site.includes(k));
  const words = ownWordsRefuse(breakers, { rehabDeal: t.rehabDeal ?? null });
  // A builder the book knows only as one who builds (audit, 2026-11-23,
  // NL5): every type we hold for them is new construction (a
  // dispo-type-new-construction tag, a "builder" tag, found off permits) and
  // their own buy box names no rehab appetite. A house to fix isn't theirs;
  // a lot, land and a full gut are (rehabDeal false or null).
  const buildsOnly = t.rehabDeal === true && (mk.types || []).length > 0
    && mk.types.every((x) => x === "new-construction") && !b.rehabAppetite;
  const dealbreaker = breakers.notBuying ? words
    : refused ? refused
    : siteHit.length ? `they said no ${siteHit.map((k) => SITE_NO[k] || k).join(" or ")}`
    : t.island && breakers.island ? "they don't do islands"
    : t.onMarket && breakers.offMarketOnly ? "they want off-market only"
    : words || (buildsOnly ? BUILDS_ONLY : null);
  if (dealbreaker) reasons.push(`won't take it (${dealbreaker})`);

  // Someone we are actually talking to (shared/talked-to.js) — Matt,
  // 2026-09-29: wave 2 on 3511 NE 153rd went by location tags alone, and the
  // buyers already in conversation scored no better than strangers.
  const talking = i.relationship === "talking" ? 8 : 0;
  if (talking) reasons.push("we're talking with them");

  let score = location + price + recency + tierPts + strategy + box + talking + type;
  if (spokenFor(i)) { score -= 10; reasons.push("committed to another live deal"); }
  return {
    score: Math.max(0, Math.min(100, Math.round(score))),
    parts: { location, areaFit, price, priceOut, recency, tier: tierPts, strategy, box, talking, type, typeRefused: fit.refuses, areaKnown, dealbreaker,
      // Why a buyer who buys there isn't sent it (leftOffDealBuyers).
      boughtHere, saidFit: Boolean(said.fit), areaElsewhere: said.elsewhere ? said.elsewhereLabels.slice(0, 3) : null },
    reasons,
  };
}

/**
 * pickDealBuyers(ranked, { exclude, manufactured, land, email }) → everyone a deal goes to, best fit first
 *
 * `ranked` rows carry rank, rankParts, tier, phone, email, onLiveDeal, alreadyBlasted.
 * Matt, 2026-10-21: no waves, no tiers, no cap. A deal under contract goes,
 * all at once, to every buyer who fits its area (rankParts.areaFit: bought
 * in this city, or told us this city, zip or region). VIPs are buyers like
 * the rest. 7034 S K St, Tacoma (2026-09-28) went to fifteen Snohomish and
 * Eastside VIPs on tier and price alone; tier and score never send a deal.
 * A buyer whose own buy box rules it out (its price band, a kind of house,
 * rehab or lot they said no to) is left off: it only ever narrows on their
 * own words.
 *
 * A mobile home (`manufactured`) goes by who buys them instead: only buyers
 * who said they do, in any area unless every area they gave is elsewhere —
 * the twenty who told us are mostly cold and mostly have no area on file.
 * A buyer who refuses the kind is never picked. Land (`land`) goes the same
 * way, to the buyers who build: builders found off permits, buyers tagged
 * new construction or land.
 * `email` lets a buyer with no phone in, to be emailed rather than texted.
 */
export function pickDealBuyers(ranked = [], { exclude = "blasted", manufactured = false, land = false, email = false, luxuryLot = false } = {}) {
  // A luxury lot goes to its buyers by phone call, one at a time, and a
  // builder the luxury lane found gets no deal text at all (Matt,
  // 2026-12-03: "we need to call individually").
  if (luxuryLot) return [];
  const reachable = (i) => Boolean(i.phone || (email && i.email));
  const byKind = manufactured || land;
  const fits = byKind
    ? (i) => (i.rankParts?.type || 0) > 0 && !(i.rankParts?.areaKnown && !(i.rankParts?.location > 0))
    : (i) => Boolean(i.rankParts?.areaFit) && !((i.rankParts?.box || 0) < 0) && !i.rankParts?.priceOut;
  return ranked
    .filter((i) => reachable(i) && !isBlockedBuyer(i) && !laneBuilder(i) && !spokenFor(i) && !i.rankParts?.typeRefused && !i.rankParts?.dealbreaker)
    .filter(fits)
    .filter((i) => exclude !== "blasted" || !i.alreadyBlasted)
    .sort((a, b) => b.rank - a.rank);
}

/**
 * leftOffDealBuyers(ranked, { exclude, manufactured, land, email }) → [{ contactId, name, tier, why }]
 *
 * Who buys where the deal is (they bought in its city or named its area; for
 * a mobile home or land, they buy that kind) and still isn't sent it, with
 * the one reason that kept them off. 2026-11-09: the rules that only ever
 * narrow on a buyer's own words drop buyers silently, and an out-of-date buy
 * box drops one who would have wanted the deal; the wave preview shows every
 * drop so Matt can fix the box. Someone who already had the deal isn't listed.
 */
export function leftOffDealBuyers(ranked = [], { exclude = "blasted", manufactured = false, land = false, email = false, luxuryLot = false, limit = 300 } = {}) {
  const picked = new Set(pickDealBuyers(ranked, { exclude, manufactured, land, email, luxuryLot }).map((i) => i.contactId));
  const byKind = manufactured || land;
  const out = [];
  for (const i of ranked) {
    if (out.length >= limit) break;
    if (picked.has(i.contactId) || (exclude === "blasted" && i.alreadyBlasted)) continue;
    const p = i.rankParts || {};
    const tie = byKind ? (p.type || 0) > 0 : Boolean(p.boughtHere || p.saidFit || p.areaFit);
    if (!tie) continue;
    const boxReason = (i.rankReasons || []).find((r) => r.startsWith("their buy box rules it out"));
    const why = isBlockedBuyer(i) ? "opted out"
      : luxuryLot ? "a luxury lot: you call the buyers, no mass text"
      : laneBuilder(i) ? LANE_BUILDER_WHY
      : !(i.phone || (email && i.email)) ? (email ? "no phone or email on file" : "no phone on file")
      : spokenFor(i) ? "committed to another live deal"
      : p.dealbreaker ? p.dealbreaker
      : p.typeRefused ? "won't take this kind of house"
      : p.areaElsewhere ? `their areas are elsewhere (${p.areaElsewhere.join(", ")})`
      : p.priceOut ? "outside their price band"
      : (p.box || 0) < 0 ? boxReason || "their buy box rules it out"
      : byKind && p.areaKnown && !(p.location > 0) ? "they buy elsewhere"
      : null;
    if (why) out.push({ contactId: i.contactId, name: i.name || "", tier: i.tier || null, why });
  }
  return out;
}

// A blast draft that is going out, or about to.
const BLAST_DRAFT_LIVE = new Set(["draft", "scheduled", "sending"]);

// A deal Matt texted a buyer himself (ghl-broker/hand-reply.js, and the
// ledger backfill for the deals his scripts sent after 10/21). Its own event
// type, not blast_sent: the pulse's after-deal group, the Slack waves post
// and the ghost penalty read blast_sent and stay as they were. Who already
// has a deal reads both.
export const DEAL_HAND_SENT = "deal_hand_sent";
export const DEAL_SENT_TYPES = ["blast_sent", DEAL_HAND_SENT];

/** sentTo(offer, events) → Set(contactId): the buyers a send of this deal is recorded for, by the app or by hand. */
export function sentTo(offer = {}, events = []) {
  const out = new Set();
  for (const e of events || []) {
    if (e?.type === DEAL_HAND_SENT && e.contactId && e.offerId && e.offerId === offer?.id) out.add(e.contactId);
    else if (e?.type === "blast_sent" && e.contactId && e.offerId === offer?.id && offer?.id) out.add(e.contactId);
  }
  return out;
}

/**
 * blastedTo(offer, { events, drafts }) → Set(contactId)
 *
 * Everyone this deal has gone to or is about to go to. That means:
 *   - a blast_sent recorded for the offer, or the deal texted by hand
 *     (deal_hand_sent);
 *   - a GHL-workflow blast, which knows its tag and label but not its deal,
 *     matched on one of the deal's blast tags or its street;
 *   - anyone on one of the deal's app waves (deal.blasts[].contactIds);
 *   - a blast draft for the deal still waiting to go.
 * A wave that read only what had already sent would draft a wave-1 buyer
 * again while their first text was still waiting in the outbox.
 */
export function blastedTo(offer = {}, { events = [], drafts = [] } = {}) {
  const out = new Set();
  const tags = new Set((offer?.deal?.blastTags || []).map((t) => String(t || "").toLowerCase()).filter(Boolean));
  for (const id of sentTo(offer, events)) out.add(id);
  for (const e of events || []) {
    if (e?.type !== "blast_sent" || !e.contactId) continue;
    if (e.offerId) { if (e.offerId === offer?.id) out.add(e.contactId); continue; }
    const tag = String(e.data?.tag || "").toLowerCase();
    if ((tag && tags.has(tag)) || sameStreet(e.address || e.data?.label || "", offer?.address || "")) out.add(e.contactId);
  }
  for (const b of offer?.deal?.blasts || []) for (const id of b?.contactIds || []) if (id) out.add(id);
  for (const d of drafts || []) {
    if (d?.contactId && d.outbound?.kind === "blast_open" && d.outbound?.offerId === offer?.id && BLAST_DRAFT_LIVE.has(d.status)) out.add(d.contactId);
  }
  return out;
}

/** engagementFromEvents(events) → Map(contactId → { blasts, viewed, evaluating, committed, passed, talks, lastEngagedAt }) */
export function engagementFromEvents(events = []) {
  const out = new Map();
  for (const ev of events) {
    if (!ev?.contactId) continue;
    const e = out.get(ev.contactId) || { blasts: 0, viewed: 0, evaluating: 0, committed: 0, passed: 0, talks: 0, lastEngagedAt: "" };
    if (ev.type === "blast_sent") e.blasts++;
    // A logged call, or a fact learned from them: evidence of a conversation,
    // not of a deal, so it leaves lastEngagedAt (the deal clock) alone.
    else if (TALK_EVENT_TYPES.includes(ev.type)) { if (isTalkEvent(ev)) e.talks++; }
    else {
      if (ev.type === "dataroom_viewed") e.viewed++;
      else if (ev.type === "investor_evaluating") e.evaluating++;
      else if (ev.type === "investor_committed") e.committed++;
      else if (ev.type === "investor_passed") e.passed++;
      if (String(ev.at) > e.lastEngagedAt) e.lastEngagedAt = ev.at;
    }
    out.set(ev.contactId, e);
  }
  return out;
}

export const ENGAGEMENT_TYPES = ["blast_sent", "dataroom_viewed", "investor_evaluating", "investor_committed", "investor_passed"];
