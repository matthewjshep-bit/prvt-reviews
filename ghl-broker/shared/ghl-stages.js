// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// ghl-stages.js — GHL's Acquisitions card follows the agent's offers.
//
// Matt, 2026-10-13 (a diagram): GHL is the source of truth for where an agent
// is, in four stages, and the offer's stage (shared/offer-stage.js) drives it:
//
//   Tier 2     agent nurture: has replied, nothing live     every offer passed, or none
//   Tier 1     a property identified                        a house they gave us, nothing closed it (drafts are neutral)
//   Offer Out  our number is out                            Sent, Countered or Hot
//   Contract   under contract                               Accepted (a closed deal: the card is won)
//
// The highest stage across the agent's current offers wins. A person still
// moves cards in GHL: the plan only moves a card when the agent's newest
// offer event is later than the card's last move ("newest wins"). A card
// dragged after that is reported as "you moved it" and left alone.
//
// Never: a contact with two open cards (a person's call), a won card, a move
// into Tier 2 while a published "Tier 2+3 nurture" workflow would text them on
// it (unless `allowNurtureTrigger`), or a card in a stage that's going away —
// the one-time migration (ghl-broker/acq-migrate.js) moves those. A card is
// created for an agent with something live and no card, and — with
// `tier2Repliers` — in Tier 2 for an agent we've talked with and have
// nothing live for (Matt, 2026-10-16: "should have an opp in tier 2 so we
// know to follow up with her").
//
// Ships OFF (`ghlStages.mode`); the plan is kept every morning as a report.
// Pure. The runners (ghl-broker/tier-check.js) read GHL and the book.

import { annotateCurrent } from "./current-offer.js";
import { offerStage, offerStageAt } from "./offer-stage.js";
import { LIVE_DEAL_STAGES } from "./offer-status.js";
import { saysRealWork, saysTurnkey, saysCosmeticOnly } from "./flip-read.js";
import { parseUsAddress, normalizeUsAddress, sameStreetLoose } from "./us-address.js";
import { connectedCall } from "./talked-to.js";
import { NEEDS_MATT_STAGE_RX, NEEDS_MATT_STAGE_NAME } from "./needs-matt.js";

const DAY_MS = 86400000;
const ms = (v) => { const t = typeof v === "number" ? v : Date.parse(v || ""); return Number.isFinite(t) ? t : null; };

/* ---------- a house the conversation raised (2026-10-16) ---------- */

// Matt, 2026-10-16: "Tier 1 should be allowed even if there is no draft or
// offer. As long as they've offered a valid address or have indicated it's
// an actual flip opportunity." An agent answered our first text with "it
// needs a lot of work"; the bot asked its one question, nothing was priced,
// and the card never left Tier 2. The conversation's own record says which
// houses they raised (ghl-broker/reply-agent.js files these events).
export const HOUSE_EVENT_TYPES = Object.freeze(["house_mentioned", "house_agreed", "property_details", "agent_estimate", "subject_property_set", "house_closed", "tier1_passed", "tier1_kicked", "unsubscribed"]);

// Our own texts that name a house of theirs: the app's first text, the GHL
// workflow's first text for the cohort it texted, and a check-in about a
// fresh listing of theirs. Read beside the house events so raisedHouses
// knows which house we asked about. They aren't house events themselves:
// a text of ours is no news on their card.
export const OUR_TEXT_EVENT_TYPES = Object.freeze(["outreach_sent", "outreach_enrolled", "agent_pulse_texted"]);
/** namesOurHouse(event) → whether this text of ours opened with a house of theirs (the icebreaker). */
export function namesOurHouse(e) {
  if (!e?.address) return false;
  if (e.type === "outreach_sent") return true;
  if (e.type === "outreach_enrolled") return e.data?.kind !== "followup";
  if (e.type === "agent_pulse_texted") return Boolean(e.data?.listingKey || e.data?.reason === "fresh_listing");
  return false;
}

// A house number, a street, and a town or ZIP: a place the map can find.
export function validAddress(raw) {
  const p = parseUsAddress(raw);
  return Boolean(p.houseNo && p.street && (p.city || p.zip));
}

// The same house however the thread spelled it: "15426 Stone Ave,
// Shoreline" is "15426 Stone Ave N, Shoreline, WA 98133". The number and the
// street, a direction or suffix one side left off, and the town when both
// name one.
const DIRECTIONS = new Set(["n", "s", "e", "w", "ne", "nw", "se", "sw", "north", "south", "east", "west"]);
const streetWords = (p) => normalizeUsAddress(`${p.houseNo} ${p.street}`).toLowerCase().replace(/[^a-z0-9 ]/g, "").split(/\s+/).filter((w) => w && !DIRECTIONS.has(w));
// The street as words to compare with another spelling of it: a hyphen is a
// space ("Binns-Swiger"), a suffix the USPS table leaves alone is spelled one
// way ("Lp" is "Loop"), and a town typed on with no comma ("1471 se binns
// swiger lp Shelton") comes off when the other spelling names that town.
// Rachel T., 2026-10-20: three spellings of one house read as three houses.
const SUFFIX_ALIAS = { lp: "loop", wy: "way" };
function houseWords(p, town) {
  const w = streetWords({ ...p, street: String(p.street || "").replace(/-/g, " ") }).map((x) => SUFFIX_ALIAS[x] || x);
  const t = String(town || "").toLowerCase().replace(/[^a-z0-9 ]/g, "").split(/\s+/).filter(Boolean);
  if (p.city || !t.length || w.length <= t.length + 1) return w;
  return t.every((x, i) => w[w.length - t.length + i] === x) ? w.slice(0, -t.length) : w;
}
// The same street, another number: the agent correcting a house number
// ("20525 Ne 68th St" → "20526 NE 68th St, Redmond"; Loren K., 2026-10-19).
function renumbered(from, to) {
  const pa = parseUsAddress(from), pb = parseUsAddress(to);
  if (!pa.houseNo || !pb.houseNo || pa.houseNo === pb.houseNo) return false;
  const ca = String(pa.city || "").trim().toLowerCase(), cb = String(pb.city || "").trim().toLowerCase();
  if (ca && cb && ca !== cb) return false;
  const wa = houseWords(pa, pb.city).slice(1), wb = houseWords(pb, pa.city).slice(1);
  return wa.length > 0 && wa.join(" ") === wb.join(" ");
}
export function sameRaisedHouse(a, b) {
  const pa = parseUsAddress(a), pb = parseUsAddress(b);
  if (!pa.houseNo || pa.houseNo !== pb.houseNo) return false;
  const ca = String(pa.city || "").trim().toLowerCase(), cb = String(pb.city || "").trim().toLowerCase();
  if (ca && cb && ca !== cb) return false;
  if (sameStreetLoose(a, b)) return true;
  const wa = houseWords(pa, pb.city), wb = houseWords(pb, pa.city);
  return wa.length > 1 && wa.join(" ") === wb.join(" ");
}

/**
 * raisedHouses({ events, offers, now, staleDays }) → [{ address, at, why, open }]
 *
 * The houses an agent raised as a candidate, newest first: `open` while
 * nothing has closed them, and closed ones too, so the card goes back to
 * Tier 2 when we pass the way it does after an offer is passed. `events`
 * are one agent's HOUSE_EVENT_TYPES, with their OUR_TEXT_EVENT_TYPES
 * however old. A house is raised by:
 *   - house_mentioned with a valid address (their own words named it),
 *   - a valid address the conversation moved the thread onto
 *     (subject_property_set from the conversation, not while qualifying,
 *     and not a house our own text named: data.ours, or an earlier text
 *     of ours that named it), or
 *   - their words about it reading as real work (property_details
 *     condition / workNeeded, a house_mentioned note: flip-read.js
 *     saysRealWork), or their own rehab budget of 50K or more.
 * It is closed by a later house_closed (we passed, they passed, it's gone,
 * not our kind), a later read of their words as turnkey or cosmetic, a
 * subject_property_set marked notOurKind, a subject_property_set that moves the
 * thread to another number on the same street (a corrected typo closes the old
 * number), Pass or Kick on the Tier 1 list
 * (that house, or every house before it when the pass named none), or an
 * opt-out. A house with an
 * offer row of ours past draft is the row's to say (targetStage); a draft
 * says nothing. A raise is live for `staleDays` (ghlStages.staleTier1Days)
 * after their last word on the house. One
 * exception (Matt, 2026-10-19, Tyler E. and Loren K.): a house with a row
 * that the conversation closed is kept, closed, however old, raised or not —
 * our row made it a candidate. Only their own word
 * reopens it; our re-pricing doesn't.
 */
export function raisedHouses({ events = [], offers = [], now = Date.now(), staleDays = GHL_STAGES_DEFAULTS.staleTier1Days } = {}) {
  const evs = (events || []).filter((e) => e?.type && ms(e.at) != null).sort((x, y) => ms(x.at) - ms(y.at));
  const optOut = evs.filter((e) => e.type === "unsubscribed").map((e) => ms(e.at)).pop() ?? null;
  const houses = [];
  const rows = (offers || []).filter((o) => o?.address);
  const hasRow = (a) => rows.some((o) => sameRaisedHouse(o.address, a));
  const find = (a) => houses.find((h) => sameRaisedHouse(h.address, a));
  const raise = (a, at, why) => {
    const h = find(a);
    if (h) { h.at = at; h.why = why; h.open = true; if (!validAddress(h.address) && validAddress(a)) h.address = a; }
    else houses.push({ address: a, at, why, open: true });
  };
  // Only a house it raised is closed: a pass on the house we texted about,
  // which they never called a candidate, says nothing about the card.
  // A house with a row of ours was a candidate whether or not they raised it.
  const close = (a, at, why) => {
    const h = find(a);
    if (h && h.open) { h.open = false; h.at = at; h.why = why; }
    else if (!h && parseUsAddress(a).houseNo && hasRow(a)) houses.push({ address: a, at, why, open: false });
  };
  // The houses our own texts named, as of each event (namesOurHouse).
  const ourTexts = [];
  for (const e of evs) {
    const a = String(e.address || "").trim();
    if (OUR_TEXT_EVENT_TYPES.includes(e.type)) { if (namesOurHouse(e)) ourTexts.push(a); continue; }
    // Pass or Kick on the Tier 1 list: you looked at their card.
    if (e.type === "tier1_passed" || e.type === "tier1_kicked") {
      const why = e.type === "tier1_passed" ? "you passed from Tier 1" : "you took it off Tier 1";
      const named = parseUsAddress(a).houseNo ? find(a) : null;
      for (const h of named ? [named] : houses) close(h.address, ms(e.at), `${String(h.address).split(",")[0].trim()}: ${why}`);
      continue;
    }
    if (!parseUsAddress(a).houseNo) continue;
    const d = e.data || {};
    const at = ms(e.at);
    const street = a.split(",")[0].trim();
    if (e.type === "house_closed") { close(a, at, `${street}: ${d.why || "closed in the conversation"}`); continue; }
    // Their yes on a house (2026-10-22, 1128 N Jackson Ave: Matt quoted it by
    // text, they said "Ok", and no row of ours was on it).
    if (e.type === "house_agreed") { raise(a, at, `they said yes on ${street}`); continue; }
    // The thread moved from one number to another on the same street: the
    // old number was a typo, and whatever we made on it is that house's leftover.
    if (e.type === "subject_property_set" && d.from && renumbered(d.from, a)) {
      close(String(d.from), at, `${String(d.from).split(",")[0].trim()}: they corrected it to ${street}`);
    }
    if (e.type === "subject_property_set" && d.notOurKind) { close(a, at, `${street}: they said it's turnkey`); continue; }
    // An address they texted us moves the thread onto it: a house to look at
    // (Matt, 2026-10-29: "any surfaced addresses that we haven't really taken a
    // look at" are Tier 1). Not the underwriter's own aim (source "offer"),
    // not our icebreaker house while it's being qualified or passed, and not
    // the house our first text named at all (`ours`, 2026-10-30): they didn't
    // give us that one. The thread came back to it because we asked, and the
    // agent said it sold. Their word that it needs real work still raises it,
    // and once raised, the thread being on it keeps it live (2026-11-03, a
    // "tear down or fixer" the agent was still working with the sellers).
    // The stamp isn't the only word on it (2026-11-09, Bend): a move filed
    // before the stamp, or by a path that doesn't add it, is ours all the
    // same when a text of ours named that house first. The agent had only
    // said when she could take a call.
    const ours = d.ours || (e.type === "subject_property_set" && ourTexts.some((x) => sameRaisedHouse(x, a)));
    if (e.type === "subject_property_set" && ours) { const known = find(a); if (known?.open) known.at = at; continue; }
    if (e.type === "subject_property_set" && e.source === "conversation" && !d.qualifying && validAddress(a)) { raise(a, at, `they gave us ${street}`); continue; }
    // Their word on a house they raised keeps it live (2026-10-22, a short
    // sale the agent wrote about every few days).
    const known = find(a);
    if (known?.open && HOUSE_WORD_TYPES.has(e.type)) known.at = at;
    const words = e.type === "property_details" ? [d.condition, d.workNeeded].filter(Boolean).join(". ")
      : e.type === "house_mentioned" ? String(d.note || "") : "";
    const rehab = e.type === "agent_estimate" ? Number(d.rehab) || 0 : 0;
    if (words && (saysTurnkey(words) || saysCosmeticOnly(words))) { close(a, at, `${street}: they said it's ${saysTurnkey(words) ? "turnkey" : "light work"}`); continue; }
    if (rehab >= 50000 || (words && saysRealWork(words))) { raise(a, at, `they said ${street} needs real work`); continue; }
    if (e.type === "house_mentioned" && !d.needsAddress && validAddress(a)) raise(a, at, `they gave us ${street}`);
  }
  for (const h of houses) if (h.open && optOut != null && optOut >= h.at) { h.open = false; h.at = optOut; h.why = "they opted out"; }
  // A row past draft (sent, answered, passed) speaks for its house. A draft
  // doesn't (Matt, 2026-10-29): the raise stands on its own.
  const current = annotateCurrent(rows).filter((o) => !o.supersededBy);
  const spoken = (a) => current.some((o) => sameRaisedHouse(o.address, a) && offerStage(o).stage !== "draft");
  const fresh = (h) => now - h.at <= staleDays * DAY_MS;
  return houses
    // A close on a house with a row of ours stays, however old (above).
    .filter((h) => (h.open ? !spoken(h.address) && fresh(h) : hasRow(h.address) || fresh(h)))
    .sort((x, y) => y.at - x.at)
    .map(({ address, at, why, open }) => ({ address, at: new Date(at).toISOString(), why, open }));
}

// Their words on a house: what keeps a house they raised live (raisedHouses).
const HOUSE_WORD_TYPES = new Set(["house_mentioned", "house_agreed", "property_details", "agent_estimate"]);

export const GHL_STAGES_DEFAULTS = Object.freeze({ mode: "off", staleTier1Days: 10, allowNurtureTrigger: false, maxMovesPerRun: 100, tier2Repliers: false });

/** normalizeGhlStages(v) → { mode: "off"|"on", staleTier1Days, allowNurtureTrigger, maxMovesPerRun, tier2Repliers } */
export function normalizeGhlStages(v = {}) {
  const o = v && typeof v === "object" ? v : {};
  const n = (x, d, lo, hi) => { const k = Math.round(Number(x)); return x == null || x === "" || !Number.isFinite(k) ? d : Math.min(hi, Math.max(lo, k)); };
  return {
    mode: o.mode === "on" ? "on" : "off",
    staleTier1Days: n(o.staleTier1Days, GHL_STAGES_DEFAULTS.staleTier1Days, 3, 90),
    allowNurtureTrigger: o.allowNurtureTrigger === true,
    maxMovesPerRun: n(o.maxMovesPerRun, GHL_STAGES_DEFAULTS.maxMovesPerRun, 1, 300),
    tier2Repliers: o.tier2Repliers === true,
  };
}

// Stage names as GHL has them ("Tier 1 - Hot/Actionable, Active Deal"). The
// old ones stay readable so the migration can find the cards still in them.
const STAGE_RX = {
  newLead: /^new lead\b/i,
  contacted: /^contacted\b/i,
  tier1: /^tier\s*1\b/i,
  tier2: /^tier\s*2\b/i,
  tier3: /^tier\s*3\b/i,
  offerOut: /^offer out\b/i,
  negotiations: /^negotiations?\b/i,
  passed: /^passed on offer\b/i,
  notGood: /^not a good deal\b/i,
  contractSigned: /^contract signed\b/i,
  // The catch-all for what only Matt can do (shared/needs-matt.js, 2026-10-22).
  needsMatt: NEEDS_MATT_STAGE_RX,
  contractSent: /^contract sent\b/i,
  lost: /^lost\b/i,
};

/** The four stages the pipeline keeps, lowest first. */
export const CARD_STAGES = Object.freeze(["tier2", "tier1", "offerOut", "contract"]);
export const CARD_STAGE_LABEL = Object.freeze({ tier2: "Tier 2", tier1: "Tier 1", offerOut: "Offer Out", contract: "Contract" });
/** Stages that go away (Matt deletes them in GHL once they're empty). */
export const OLD_STAGES = Object.freeze(["newLead", "contacted", "tier3", "negotiations", "passed", "notGood", "contractSent", "lost"]);

// A card move within this long of a move the app recorded (ghl_stage_moved:
// this planner, the migration, the Tier 1 list) is the app's own, not a
// person's. A GHL workflow the bot enrolled them in is not counted: TIER 2 on
// a no ("she's listing next week") was the conversation's own read, and the
// planner must not drag that card back up on an unsent number.
export const APP_MOVE_SLACK_MS = 10 * 60000;

// A held underwrite counts as a house in hand this long (shared/tiers.js
// HELD_DAYS). The card doesn't read it: drafts are neutral (targetStage).
export const HELD_DAYS = 21;

/** stageKeys(acq) → { key: stageId } for the stages this knows, by name. `contract` is Contract Signed, else Contract Sent. */
export function stageKeys(acq) {
  const out = {};
  for (const s of acq?.stages || []) {
    const name = String(s?.name || "").trim();
    for (const [k, rx] of Object.entries(STAGE_RX)) if (!out[k] && rx.test(name)) out[k] = s.id;
  }
  // With both, Contract Signed is the one kept and Contract Sent goes away.
  const contract = out.contractSigned || out.contractSent;
  if (contract) out.contract = contract;
  return out;
}

/** stageKeyOf(keys, stageId) → "tier1" | "tier2" | "offerOut" | "contract" | an old key | null */
export function stageKeyOf(keys, stageId) {
  if (!stageId) return null;
  for (const k of CARD_STAGES) if (keys[k] === stageId) return k;
  if (keys.needsMatt && keys.needsMatt === stageId) return "needsMatt";
  for (const k of OLD_STAGES) if (keys[k] === stageId) return k;
  return null;
}

// Rank: what wins when an agent has more than one house. A closed deal sits
// below anything live, so a new house reopens the relationship.
const RANK = { contract: 5, offerOut: 4, tier1: 3, won: 2, tier2: 1 };

/**
 * targetStage({ offers, now, lastIn, staleDays }) → { to: "contract"|"offerOut"|"tier1"|"tier2"|null, won, why, at, offerId }
 *
 * `offers` are the agent's rows (lean is fine), drafts included. Superseded
 * rows don't count. `at` is the newest offer event across their current rows
 * (offerStageAt). `to` is null when the agent has no offers at all.
 *
 * A draft — held, or priced and never sent — is neutral: it neither puts
 * the card in Tier 1 nor takes it out (Matt, 2026-10-29: "let's just have
 * drafts be neutral"). Tier 1 is the conversation's (raisedHouses): a house
 * they gave us that nothing has closed. Janette M.'s Kent condo was passed,
 * and a leftover draft on "190th Ave E" — a house we'd passed on ten days
 * before — put her straight back in Tier 1. Our pass on a draft is a row
 * past draft, so it still sends the card back to Tier 2. `lastIn` is
 * accepted and unused here.
 */
export function targetStage({ offers = [], now = Date.now(), lastIn = null, staleDays = GHL_STAGES_DEFAULTS.staleTier1Days, raised = [] } = {}) {
  const rows = annotateCurrent((offers || []).filter(Boolean)).filter((o) => !o.supersededBy);
  let best = null;
  let at = null;
  const consider = (key, o, why) => {
    if (!best || RANK[key] > RANK[best.key]) best = { key, offerId: o.id || null, why };
  };
  for (const o of rows) {
    const s = offerStage(o);
    if (s.stage === "draft") continue;
    const t = offerStageAt(o);
    if (t != null) at = Math.max(at ?? t, t);
    if (s.sub === "accepted") {
      if (o.deal && !LIVE_DEAL_STAGES.has(o.deal.stage)) consider("won", o, "the deal closed");
      else consider("contract", o, "under contract");
    } else if (s.stage === "sent" || s.sub === "countered" || s.sub === "hot") consider("offerOut", o, s.sub ? `responded: ${s.sub}` : s.why);
    else consider("tier2", o, `every house passed (${s.why})`);
  }
  // A house they raised that nothing closed is Tier 1 with no row behind it
  // (raisedHouses), and one the conversation closed is Tier 2 when nothing
  // else is live. The conversation is then the newest thing the card follows.
  const said = (raised || []).find((h) => h.open);
  const shut = said ? null : (raised || []).find((h) => !h.open);
  const heard = said && (!best || RANK.tier1 > RANK[best.key]) ? { key: "tier1", h: said }
    : shut && !best ? { key: "tier2", h: shut } : null;
  if (heard) {
    best = { key: heard.key, offerId: null, why: heard.h.why, raised: heard.h.address };
    const t = ms(heard.h.at);
    if (t != null) at = Math.max(at ?? t, t);
  }
  if (!best) return { to: null, won: false, why: "no offers", at, offerId: null };
  const won = best.key === "won";
  return { to: won ? "contract" : best.key, won, why: best.why, at, offerId: best.offerId, ...(best.raised ? { raised: best.raised } : {}) };
}

/**
 * cardHeldBy({ offers, now, staleDays }) → null | { to, label, offerId, address, text }
 *
 * After a pass: the house that keeps the card above Tier 2, in words. Null
 * when nothing does (the card goes to Tier 2). Matt, 2026-10-16 (Toril S.):
 * he passed her house and the card stayed in Tier 1. Her other house, a held
 * draft, kept it there as the rule says, but nothing told him so.
 */
export function cardHeldBy({ offers = [], now = Date.now(), staleDays = GHL_STAGES_DEFAULTS.staleTier1Days, raised = [] } = {}) {
  const t = targetStage({ offers, now, staleDays, raised });
  if (!t.to || t.to === "tier2" || t.won) return null;
  if (t.raised && t.to === "tier1") {
    const street = String(t.raised).split(",")[0].trim();
    return { to: "tier1", label: CARD_STAGE_LABEL.tier1, offerId: null, address: t.raised,
      text: `The GHL card stays in Tier 1: they raised ${street} in the conversation and nothing has closed it. It goes to Tier 2 once we pass on it or ${staleDays} days go by.` };
  }
  const o = (offers || []).find((x) => x?.id === t.offerId) || null;
  const street = String(o?.address || "").split(",")[0].trim() || "another house";
  const label = CARD_STAGE_LABEL[t.to];
  const because = {
    offerOut: `our number on ${street} is still out`,
    contract: `${street} is under contract`,
  }[t.to];
  return { to: t.to, label, offerId: t.offerId, address: o?.address || "", text: `The GHL card stays in ${label}: ${because}.` };
}

/**
 * planCard({ acq, keys, cards, offers, contactId, name, lastIn, openPromise, nurtureLive, settings, now })
 *   → { move } | { create } | { youMoved } | { skip }
 *
 * One agent. `cards` are their opportunities in the Acquisitions pipeline
 * (pipelineStageId, status, lastStageChangeAt when the read has it — the
 * per-contact search doesn't, and then the newest offer event wins).
 * `replied`: an agent's last word to us (never one who opted out) — the
 * Tier 2 card for a conversation (repliedCard). `cardMade`: the app has
 * made a card for them before. `handMoves`: when a person set the card's
 * stage in the app (ghl_stage_set, the companion window) — theirs, like a
 * drag in GHL, and it stands until an offer event comes after it.
 * `needsMatt`: the one thing only Matt can do for this agent right now
 * (shared/needs-matt.js, { kind, why, at }). The card goes to the "Needs
 * Matt" stage while it's open — above every stage but Contract — and back to
 * where the offers put it once it's gone. No stage by that name: no effect.
 */
export function planCard({ acq = null, keys = null, cards = [], offers = [], contactId = "", name = "", lastIn = null, openPromise = false, nurtureLive = [], appMoves = [], handMoves = [], replied = null, cardMade = false, raised = [], needsMatt = null, settings = {}, now = Date.now() } = {}) {
  const cfg = normalizeGhlStages(settings);
  const k = keys || stageKeys(acq);
  const label = (key) => (key === "needsMatt" ? NEEDS_MATT_STAGE_NAME : CARD_STAGE_LABEL[key] || key);
  const nameOf = new Map((acq?.stages || []).map((s) => [s.id, String(s.name || "").trim()]));
  if (!acq?.id) return { skip: "no Acquisitions pipeline" };
  const mine = (cards || []).filter((c) => c && (!c.pipelineId || c.pipelineId === acq.id));
  const open = mine.filter((c) => String(c.status || "open") === "open");
  if (open.length > 1) return { skip: "two open cards — a person's call" };
  const offersT = targetStage({ offers, now, lastIn, staleDays: cfg.staleTier1Days, raised });
  // Something only Matt can do outranks the offers' stage, except a house
  // under contract or a closed deal: those cards stay where he tracks them.
  const need = needsMatt?.kind && k.needsMatt && offersT.to !== "contract" && !offersT.won ? needsMatt : null;
  // Its time is when it landed (the runner's landedAt), so a drag from before
  // it doesn't read as a person moving the card away from it (2026-10-22).
  const t = need ? { ...offersT, to: "needsMatt", why: need.why || "needs you", at: ms(need.landedAt) ?? ms(need.at) ?? offersT.at, need: true } : offersT;
  // A card the conversation put in Tier 1 (raisedHouses): the runner checks
  // GHL's tags first, as it does for a conversation's Tier 2 card, so a
  // homeowner telling us about their own house is never an agent's lead.
  const base = { contactId, why: t.why, ...(t.raised ? { conversation: true, house: t.raised } : {}) };

  // No open card: create one for something live; a lost or abandoned card is reopened instead.
  if (!open.length) {
    if (!t.to || t.to === "tier2" || t.won) {
      const r = cfg.tier2Repliers && replied ? repliedCard({ k, mine, nameOf, contactId, name, replied, cardMade, nurtureLive, cfg }) : null;
      return r || { skip: t.to ? "nothing live and no open card" : "no offers and no open card" };
    }
    if (!k[t.to]) return { skip: `no ${label(t.to)} stage in the Acquisitions pipeline` };
    const closed = mine.filter((c) => !/^won$/i.test(String(c.status || ""))).sort((a, b) => String(b.lastStageChangeAt || b.updatedAt || "").localeCompare(String(a.lastStageChangeAt || a.updatedAt || "")))[0];
    if (closed) return { move: { ...base, opportunityId: closed.id, from: `${nameOf.get(closed.pipelineStageId) || "?"} (${closed.status})`, to: label(t.to), toKey: t.to, toStageId: k[t.to], status: "open" } };
    return { create: { ...base, name: name || "Agent", to: label(t.to), toKey: t.to, toStageId: k[t.to] } };
  }

  const card = open[0];
  const at = stageKeyOf(k, card.pipelineStageId);
  const from = nameOf.get(card.pipelineStageId) || at || card.pipelineStageId;
  // Tier 3 is folded into Tier 2 (Matt, 2026-10-13): a card that still lands
  // there — a GHL workflow, a drag — is moved on, whoever put it there.
  const folded = at === "tier3";
  if (!CARD_STAGES.includes(at) && !folded && at !== "needsMatt") return { skip: `in ${from} — the migration moves it`, old: true };

  // The newest stage a person set in the app. GHL's per-contact search
  // doesn't say when the card last moved, so this time stands in for it.
  const handAt = Math.max(-Infinity, ...(handMoves || []).map(ms).filter((x) => x != null));

  let to = t.to;
  let why = t.why;
  if (!to && folded) { to = "tier2"; why = "Tier 3 joins Tier 2"; }
  // Done with what needed him, and nothing else live: back to nurture.
  if (!to && at === "needsMatt") { to = "tier2"; why = "nothing needs you on it any more"; }
  if (!to) {
    // No offers: a Tier 1 card nothing came of goes back to nurture after a while.
    if (at !== "tier1" || openPromise) return { skip: "no offers" };
    const latest = Math.max(ms(card.lastStageChangeAt || card.updatedAt || card.dateAdded) ?? -Infinity, handAt);
    const inTier = Number.isFinite(latest) ? latest : null;
    const spoke = ms(lastIn);
    const staleMs = cfg.staleTier1Days * DAY_MS;
    if (inTier == null || now - inTier < staleMs || (spoke != null && now - spoke < staleMs)) return { skip: "a new Tier 1 card, nothing priced yet" };
    to = "tier2";
    why = `nothing priced and nothing from them in ${cfg.staleTier1Days}+ days`;
  }
  if (!k[to]) return { skip: `no ${label(to)} stage in the Acquisitions pipeline` };

  // Newest wins: a person moved the card after the last thing the offers did.
  // A move the app made — this planner, the one-time migration, the Tier 1
  // list, or a GHL workflow the bot enrolled them in — is not a person's: on
  // 2026-10-14 Eric B. and Korey P. read "you moved it" off the
  // migration's own move into Tier 1, so nothing could ever take them out.
  const cardAt = ms(card.lastStageChangeAt);
  const appMade = cardAt != null && (appMoves || []).some((x) => { const m = ms(x); return m != null && Math.abs(m - cardAt) <= APP_MOVE_SLACK_MS; });
  // A stage set in the companion is the card's last move unless GHL says it
  // moved again after (the PUT itself lands within seconds of the record).
  const handLast = Number.isFinite(handAt) && (cardAt == null || handAt >= cardAt - APP_MOVE_SLACK_MS);
  const personAt = handLast ? handAt : appMade ? null : cardAt;
  if (!folded && t.to && personAt != null && t.at != null && personAt > t.at && (to !== at || t.won)) {
    return { youMoved: { ...base, opportunityId: card.id, from, wanted: label(to) } };
  }
  if (to === at) {
    if (t.won) return { move: { ...base, opportunityId: card.id, from, to: label(to), toKey: to, toStageId: k[to], status: "won", why: "the deal closed" } };
    return { skip: `already in ${from}` };
  }
  const move = { ...base, why, opportunityId: card.id, from, to: label(to), toKey: to, toStageId: k[to], ...(t.won ? { status: "won" } : {}) };
  if (to === "tier2" && (nurtureLive || []).length && !cfg.allowNurtureTrigger) {
    move.blocked = `${nurtureLive.map((w) => w.name).join(", ")} is published and would text them on this move`;
  }
  return { move };
}

/**
 * repliedCard(…) → { create } | { move } | { skip } | null
 *
 * An agent we've talked with and have nothing live for, with no open card,
 * goes in Tier 2: that's where Matt looks for who to follow up with (Matt,
 * 2026-10-16, Deanna W.: "no fixers right now, I'll call when I have one" —
 * no offer, so no card, and nothing in GHL said to check in). The create and
 * the reopen carry `replier: true` so a runner can put them behind the
 * offers' own moves.
 *   - their newest card is closed: reopened in Tier 2 only when they wrote
 *     after it was closed (whoever closed it had seen the conversation);
 *     lost is a person's call and stays lost; won stays won and a word since
 *     makes a new card;
 *   - no card at all, but the app made one before: someone deleted it, and it
 *     stays deleted (Tyler E., 2026-10-15). It also keeps a card GHL's search
 *     hasn't caught up with yet from being made twice.
 */
function repliedCard({ k, mine, nameOf, contactId, name, replied, cardMade, nurtureLive, cfg }) {
  if (!k.tier2) return null;
  const why = "they wrote back, nothing live";
  const blocked = (nurtureLive || []).length && !cfg.allowNurtureTrigger
    ? { blocked: `${nurtureLive.map((w) => w.name).join(", ")} is published and would text them on this move` } : {};
  const closedAt = (c) => ms(c.lastStatusChangeAt || c.updatedAt || c.lastStageChangeAt);
  const last = [...mine].sort((a, b) => (closedAt(b) ?? 0) - (closedAt(a) ?? 0))[0];
  if (last) {
    const status = String(last.status || "");
    if (/^lost$/i.test(status)) return { skip: "their card is marked lost — a person's call" };
    const at = closedAt(last);
    if (at != null && !((ms(replied) ?? 0) > at)) return { skip: `their card was closed (${status}) after their last word` };
    if (!/^won$/i.test(status)) {
      return { move: { contactId, why, opportunityId: last.id, from: `${nameOf.get(last.pipelineStageId) || "?"} (${status})`, to: CARD_STAGE_LABEL.tier2, toKey: "tier2", toStageId: k.tier2, status: "open", replier: true, ...blocked } };
    }
  } else if (cardMade) return { skip: "the card the app made for them is gone; a deleted card stays deleted" };
  return { create: { contactId, why, name: name || "", to: CARD_STAGE_LABEL.tier2, toKey: "tier2", toStageId: k.tier2, replier: true, ...blocked } };
}

// What GHL's thread says, for an agent the bot never summarised (Matt,
// 2026-10-19: "all agents who HAVE responded (not negatively like stop, etc)").
// The app's own record of a reply is the bot's summary, and 153 agents who
// wrote back had none: the July and August lists the bot never answered,
// threads it was stopped on, texts it held as a workflow's.
const TALKING_TYPES = /SMS|EMAIL|WHATSAPP|FB|IG|GMB|LIVE_CHAT/;
// A tapback ("Liked “…”", "👍 to “…”") is a phone's, not a word.
const REACTION_RE = /^(?:liked|loved|laughed at|emphasized|disliked|questioned|reacted \S+ to|\S{1,4} to)\s+[“"]/i;
// An office line answering for them (eXp's care desk, Redfin, a bank).
const AUTO_REPLY_RE = /thank you for contacting|not a monitored|couldn'?t understand your response|you'?ve reached|this is an automated|auto-?reply|out of (?:the )?office|use a different number for text/i;
const OPT_OUT_RE = /^\s*(?:stop|unsubscribe|end|quit|cancel)\b[\s.!]*$|\b(?:unsubscribe|remove me|remove (?:me )?from (?:your |the )?list|take me off|do not (?:text|contact)|don'?t (?:text|contact|message)|stop texting|wrong (?:number|person)|lose (?:this|my) number|no more texts)\b/i;

/**
 * theirWordInGhl(messages) → { at } | { optedOut: true } | null
 *
 * An agent's newest real word in a GHL thread: a text or email from them, or
 * a call that connected. A tapback, an office's auto-reply and an empty body
 * aren't one. Anything that asks us to stop, or GHL turning DND on, is an
 * opt-out however warm a later text is.
 */
export function theirWordInGhl(messages = []) {
  let at = null;
  for (const m of messages || []) {
    const body = String(m?.body || "").trim();
    if (/DnD enabled/i.test(body)) return { optedOut: true };
    if (String(m?.direction || "").toLowerCase() !== "inbound") continue;
    const type = String(m?.messageType || m?.type || "").toUpperCase();
    let real = false;
    if (type.includes("CALL")) {
      real = connectedCall({ durationSec: m?.meta?.call?.duration, status: m?.meta?.call?.status || m?.status || "" });
    } else if (TALKING_TYPES.test(type) && body) {
      if (OPT_OUT_RE.test(body)) return { optedOut: true };
      real = !REACTION_RE.test(body) && !AUTO_REPLY_RE.test(body);
    }
    const t = Date.parse(m?.dateAdded || "");
    if (real && Number.isFinite(t) && (at == null || t > at)) at = t;
  }
  return at == null ? null : { at: new Date(at).toISOString() };
}

/**
 * planHandMove({ acq, keys, cards, to, contactId, name, nurtureLive })
 *   → { move } | { create } | { skip } | { refuse }
 *
 * Matt sets an agent's Acquisitions stage from the companion window (2026-10-17:
 * "what pipeline stage the person is in AND ability to edit/move stage").
 * `to` is one of CARD_STAGES. Their open card moves; with none open, their
 * newest closed card that isn't won is reopened there (he chose the stage, so
 * a lost card is his to reopen), and with no card at all one is made.
 * Refused: two open cards (which one is a person's call in GHL), a stage the
 * pipeline doesn't have, and a move into Tier 2 while a published tier
 * nurture would text them on it — the same guard the offers' moves keep.
 * The runner records it as `ghl_stage_set`, so planCard leaves it alone
 * until an offer event comes after it.
 */
export function planHandMove({ acq = null, keys = null, cards = [], to = "", contactId = "", name = "", nurtureLive = [] } = {}) {
  if (!CARD_STAGES.includes(to)) return { refuse: "That isn't one of the four Acquisitions stages." };
  if (!acq?.id) return { refuse: "GHL has no Acquisitions pipeline with Tier 1 and Tier 2 stages." };
  const k = keys || stageKeys(acq);
  const label = CARD_STAGE_LABEL[to];
  if (!k[to]) return { refuse: `GHL's Acquisitions pipeline has no ${label} stage.` };
  const nameOf = new Map((acq.stages || []).map((s) => [s.id, String(s.name || "").trim()]));
  const mine = (cards || []).filter((c) => c && (!c.pipelineId || c.pipelineId === acq.id));
  const open = mine.filter((c) => String(c.status || "open") === "open");
  if (open.length > 1) return { refuse: "They have two open cards in Acquisitions. Move the right one in GHL." };
  if (to === "tier2" && (nurtureLive || []).length) {
    return { refuse: `${nurtureLive.map((w) => w.name).join(", ")} is published in GHL and would text them on a move to Tier 2. Move it in GHL if that's what you want.` };
  }
  const base = { contactId, to: label, toKey: to, toStageId: k[to] };
  if (open.length) {
    const card = open[0];
    if (card.pipelineStageId === k[to]) return { skip: `Already in ${label}.` };
    return { move: { ...base, opportunityId: card.id, from: nameOf.get(card.pipelineStageId) || "" } };
  }
  const when = (c) => String(c.lastStatusChangeAt || c.updatedAt || c.lastStageChangeAt || "");
  const closed = mine.filter((c) => !/^won$/i.test(String(c.status || ""))).sort((a, b) => when(b).localeCompare(when(a)))[0];
  if (closed) return { move: { ...base, opportunityId: closed.id, from: `${nameOf.get(closed.pipelineStageId) || "?"} (${closed.status})`, status: "open" } };
  return { create: { ...base, name: name || "Agent" } };
}

/**
 * planStageMoves({ acq, opportunities, offers, lastIn, openPromiseContacts, nurtureLive, settings, now })
 *   → { moves, creates, youMoved, counts }
 *
 *   opportunities        GHL search rows in the pipeline ({ id, contactId, pipelineStageId, status, lastStageChangeAt, contact })
 *   offers               the book's lean rows, drafts included
 *   lastIn               Map contactId → ISO of their last word
 *   openPromiseContacts  Set of contactIds we owe a number or an answer
 *   nurtureLive          [{ id, name }] published nurture workflows a Tier 2 move would start
 *   appMoves             Map contactId → [ISO] of card moves the app made (ghl_stage_moved; APP_MOVE_SLACK_MS)
 *   repliers             Map contactId → ISO of an agent's last word (opt-outs left out): Tier 2 cards, with tier2Repliers
 *   cardsMade            Set of contactIds the app has made a card for
 */
export function planStageMoves({ acq = null, opportunities = [], offers = [], lastIn = new Map(), openPromiseContacts = new Set(), nurtureLive = [], appMoves = new Map(), handMoves = new Map(), repliers = new Map(), cardsMade = new Set(), raised = new Map(), needsMatt = new Map(), settings = {}, now = Date.now() } = {}) {
  const counts = { considered: 0, planned: 0, blocked: 0, created: 0, youMoved: 0, old: 0, tier2Repliers: 0, conversation: 0, byMove: {} };
  const out = { moves: [], creates: [], youMoved: [], counts };
  if (!acq?.id) return out;
  const keys = stageKeys(acq);
  const offersBy = new Map();
  for (const o of offers || []) { if (!o?.contactId) continue; if (!offersBy.has(o.contactId)) offersBy.set(o.contactId, []); offersBy.get(o.contactId).push(o); }
  const cardsBy = new Map();
  for (const o of opportunities || []) {
    if (o?.pipelineId && o.pipelineId !== acq.id) continue;
    if (!o?.contactId) continue;
    if (!cardsBy.has(o.contactId)) cardsBy.set(o.contactId, []);
    cardsBy.get(o.contactId).push(o);
  }
  const withRepliers = normalizeGhlStages(settings).tier2Repliers;
  const contacts = new Set([...cardsBy.keys(), ...offersBy.keys(), ...(withRepliers ? repliers?.keys?.() || [] : []), ...(raised?.keys?.() || []), ...(needsMatt?.keys?.() || [])]);
  for (const contactId of contacts) {
    counts.considered++;
    const mineOffers = offersBy.get(contactId) || [];
    const name = mineOffers.find((o) => o.contactName)?.contactName || "";
    const r = planCard({ acq, keys, cards: cardsBy.get(contactId) || [], offers: mineOffers, contactId, name,
      lastIn: lastIn?.get?.(contactId) || null, openPromise: openPromiseContacts?.has?.(contactId) || false, nurtureLive,
      appMoves: appMoves?.get?.(contactId) || [], handMoves: handMoves?.get?.(contactId) || [], replied: repliers?.get?.(contactId) || null, cardMade: cardsMade?.has?.(contactId) || false,
      raised: raised?.get?.(contactId) || [], needsMatt: needsMatt?.get?.(contactId) || null, settings, now });
    if (r.old) counts.old++;
    if (r.youMoved) { counts.youMoved++; out.youMoved.push(r.youMoved); continue; }
    if (r.create?.replier || r.move?.replier) counts.tier2Repliers++;
    if (r.create?.conversation || r.move?.conversation) counts.conversation++;
    if (r.create) { if (r.create.blocked) counts.blocked++; else counts.created++; out.creates.push(r.create); continue; }
    if (!r.move) continue;
    if (r.move.blocked) counts.blocked++; else counts.planned++;
    const key = `${r.move.from}→${r.move.to}${r.move.status === "won" ? " (won)" : ""}`;
    counts.byMove[key] = (counts.byMove[key] || 0) + 1;
    out.moves.push(r.move);
  }
  return out;
}

/**
 * boardCounts({ acq, opportunities }) → { tier2, tier1, offerOut, contract, needsMatt, old, closed }
 *
 * Open cards per kept stage, and on Needs Matt (Matt's own queue, never a
 * leftover: audit 2026-12-05); `old` is every open card still in a stage
 * that's going away.
 */
export function boardCounts({ acq = null, opportunities = [] } = {}) {
  const out = { tier2: 0, tier1: 0, offerOut: 0, contract: 0, needsMatt: 0, old: 0, closed: 0 };
  if (!acq?.id) return out;
  const keys = stageKeys(acq);
  for (const o of opportunities || []) {
    if (o?.pipelineId && o.pipelineId !== acq.id) continue;
    if (String(o.status || "open") !== "open") { out.closed++; continue; }
    const k = stageKeyOf(keys, o.pipelineStageId);
    if (CARD_STAGES.includes(k) || k === "needsMatt") out[k]++;
    else out.old++;
  }
  return out;
}

/* ---------- the one-time move off the old stages ---------- */

/**
 * planMigration({ acq, opportunities, offers, replied, nurtureLive, settings, now })
 *   → { moves: [{ contactId, opportunityId, from, to, toStageId, status?, why, blocked? }], manual: [{ contactId, why }], counts }
 *
 * Every card still in a stage that goes away (New Lead, Contacted, Tier 3,
 * Negotiations, Passed on Offer, Not a Good Deal, Contract Sent when Contract
 * Signed is kept, Lost) lands in one of the four, by the facts (Matt,
 * 2026-10-13: "map by facts"):
 *   - with offers: where targetStage puts them (a closed deal → Contract, won)
 *   - no offers, they've written to us (`replied` has them) → Tier 2
 *   - Tier 3 with nothing live → Tier 2, open, replied or not (Matt,
 *     2026-10-13: "Tier 2 should combine all the previous tier 3's")
 *   - any other old stage, no offers, never replied → Tier 2 with the card
 *     closed as abandoned; they stay in outreach
 * A closed card keeps its status and goes to Tier 2, so the old stage empties.
 * Two open cards on a contact are listed for a person, not moved.
 */
export function planMigration({ acq = null, opportunities = [], offers = [], replied = new Set(), nurtureLive = [], settings = {}, now = Date.now() } = {}) {
  const cfg = normalizeGhlStages(settings);
  const counts = { old: 0, planned: 0, blocked: 0, manual: 0, closed: 0, byMove: {} };
  const out = { moves: [], manual: [], counts };
  if (!acq?.id) return out;
  const keys = stageKeys(acq);
  if (!keys.tier1 || !keys.tier2) return out;
  const nameOf = new Map((acq.stages || []).map((s) => [s.id, String(s.name || "").trim()]));
  const offersBy = new Map();
  for (const o of offers || []) { if (!o?.contactId) continue; if (!offersBy.has(o.contactId)) offersBy.set(o.contactId, []); offersBy.get(o.contactId).push(o); }
  const cardsBy = new Map();
  for (const c of opportunities || []) {
    if (!c?.contactId || (c.pipelineId && c.pipelineId !== acq.id)) continue;
    if (!cardsBy.has(c.contactId)) cardsBy.set(c.contactId, []);
    cardsBy.get(c.contactId).push(c);
  }
  const isOld = (c) => !CARD_STAGES.includes(stageKeyOf(keys, c.pipelineStageId));
  for (const [contactId, cards] of cardsBy) {
    const old = cards.filter(isOld);
    if (!old.length) continue;
    counts.old += old.length;
    const open = cards.filter((c) => String(c.status || "open") === "open");
    if (open.length > 1 && open.some(isOld)) { counts.manual++; out.manual.push({ contactId, why: "two open cards — a person's call" }); }
    const t = targetStage({ offers: offersBy.get(contactId) || [], now });
    for (const c of old) {
      const from = nameOf.get(c.pipelineStageId) || c.pipelineStageId;
      const status = String(c.status || "open");
      let to, why, newStatus = null;
      if (status !== "open") {
        counts.closed++;
        to = /^won$/i.test(status) && keys.contract ? "contract" : "tier2";
        why = `closed (${status}): out of the old stage`;
      } else if (open.length > 1) continue;
      else if (t.to) {
        to = t.to; why = t.why;
        if (t.won) newStatus = "won";
      } else if (replied.has(contactId)) { to = "tier2"; why = "replied, nothing live"; }
      else if (stageKeyOf(keys, c.pipelineStageId) === "tier3") { to = "tier2"; why = "Tier 3 joins Tier 2"; }
      else { to = "tier2"; newStatus = "abandoned"; why = "never replied: card closed, they stay in outreach"; }
      if (!keys[to]) continue;
      const move = { contactId, opportunityId: c.id, from, to: CARD_STAGE_LABEL[to], toStageId: keys[to], why, ...(newStatus ? { status: newStatus } : {}) };
      // Any card landing in Tier 2 — open or closed — could fire a stage-change
      // trigger in GHL, so none moves there while a nurture is published.
      if (to === "tier2" && (nurtureLive || []).length && !cfg.allowNurtureTrigger) {
        move.blocked = `${nurtureLive.map((w) => w.name).join(", ")} is published and would text them on this move`;
        counts.blocked++;
      } else counts.planned++;
      const k = `${from}→${move.to}${newStatus ? ` (${newStatus})` : ""}`;
      counts.byMove[k] = (counts.byMove[k] || 0) + 1;
      out.moves.push(move);
    }
  }
  return out;
}
