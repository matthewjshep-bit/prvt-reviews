// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// standard-texts.js — the cold texts to listing agents, as Matt writes them.
//
// Matt, 2026-10-17: "simplify our initial outreach messaging to agents AND the
// followup asking about properties … keep it short and sweet, personable, and
// to the point … I think we're getting too creative." The 10/16 batch was 375
// first texts, each written fresh by the model, and the thread replies that
// followed asked for a "quick 5-minute call this week, what time works?" even
// after "the sale closed yesterday". The threads that turned into deals
// started with his own plain texts:
//
//   Brenda         "Hi Brenda, came across your listing for [the street
//                   address]. I'm local here in Seattle and buy places to fix up …
//                   Is this one a bit of a project, or pretty turnkey? And if
//                   you've got other fixers on your radar, I'm all ears."
//   Rigo           "saw your listing for [the address], I'm seattle based and
//                   do flips looking for stuff that needs a little TLC …
//                   figured I'd ask? Or any other fixers youve seen"
//   … two weeks on "We're usually looking for properties needing real rehab
//                   work, the uglier the better. Anything like that on your end?"
//   … check-in     "Hi Rigo, circling back, any fixers or distressed
//                   properties come across your desk lately?"
//
// So the first text, its follow-up and the plain check-in are one of a few
// fixed texts in that voice, filled in: never a remark about the house, never
// a joke, never a call ask. Which one an agent gets follows the contact id,
// so a day's batch doesn't all read alike and an agent's own texts don't
// repeat. The model still writes the replies to what they say, and the
// check-ins that have something real to name (a house they mentioned, a deal
// we closed together, Matt's 15).
//
// Pure. ghl-broker/reply-agent.js uses standardText() in place of the model
// for these kinds when the mode is "template".

import { streetName, openerVariant, DEFAULT_OPENER_EXAMPLES, DEFAULT_FOLLOW_UP_TEXTS, LEGACY_DEFAULT_FOLLOW_UP_TEXTS, DAY_TWO_TEXTS, DEFAULT_CHECK_IN_TEXTS, DEFAULT_HOME, withHomeBlank, COLD_LAST_RUNG_TEXTS } from "./outreach-opener.js";
import { parseUsAddress } from "./us-address.js";
import { pickVariant } from "./check-in.js";

// 2026-11-09 (Matt: check-ins personable, not AI): the pools below are v2,
// from the audit's read of the sent log. The 10-17 texts said "desk" or
// "radar" in 40% of texts against Matt's 0.9%, "on or off market" in 31%,
// "circling back", "hope you're doing well" and "TLC"; three texts a pool
// meant an agent heard the same one twice in two months. Each v2 text is one
// real thing and one question, no "once" phrase shared with the text after
// it, and passes shared/voice.js filled in with a first name and without.
// The 10-17 pools are kept as LEGACY_*: conversationAi.checkIns.pools "v1"
// puts them back in one field.

// The spare follow-up to a first text nobody answered (outreach_nudge): a
// step with no text of its own. The two follow-ups (the second names no
// house, for an agent we have no address for), then one more day-2 text.
export const NUDGE_TEXTS = [
  ...DEFAULT_FOLLOW_UP_TEXTS,
  DAY_TWO_TEXTS[3],
];
export const LEGACY_NUDGE_TEXTS = [
  ...LEGACY_DEFAULT_FOLLOW_UP_TEXTS,
  "Hi {first}, checking back on {address}. Not sure it needs enough work for us, but if you come across any fixers, listed or off market, I'm all ears.",
];

// The plain check-in (agent_pulse, nothing particular to name): an engaged
// agent (pool A).
export const CHECKIN_TEXTS = [
  "Hey {first}, anything new on your plate that needs real work?",
  "Any sellers right now who'd rather not fix it up first, {first}?",
  "{first}, seen anything rough lately, listed or not?",
  "Hi {first}, any estates or tired rentals coming up on your end?",
  "{first}, been a few weeks. Got anything that needs more than paint and carpet?",
  "Hey {first}, anything off-market lately that needs work?",
  "Any listings coming that the seller won't want to fix up, {first}?",
  "Hi {first}, got any older houses on deck that need a full redo?",
  "{first}, anyone you're working with who just wants it sold and done?",
  "Honestly the uglier the better for me. Anything like that coming up, {first}?",
];
// …to an agent who has never written back, with an offer or a Tier card
// (pool B): who it is in two words, and their town when we know it.
export const CHECKIN_COLD_TEXTS = [
  "Hi {first}, it's Matt. Anything around {town} that needs real work?",
  "{first}, any sellers near {town} who'd rather not fix it up first?",
  "Hey {first}, Matt here. Any older houses coming up that need a lot?",
  "Anything off-market around {town} I should see, {first}?",
  "Hi {first}, any estates or long-time rentals coming up near {town}?",
  "{first}, if a listing of yours ever needs too much for retail buyers, can I take a look?",
  "Hey {first}, it's Matt. Got anything that needs more than a coat of paint?",
  "Any fixers around {town} lately, {first}?",
  "Hi {first}, Matt again. Anything on your end that needs real work?",
  "{first}, got a seller who'd rather skip the repairs and the showings?",
];
// …after they told us one might be coming, with no day on it ("I may have
// one coming up", shared/follow-up.js detectLead), two weeks or more ago: the
// check-in asks about that lead, never by an address (Matt, 2026-11-09:
// check-ins never reference past properties).
export const LEAD_CHECKIN_TEXTS = [
  "{first}, any word on the one you said was coming up?",
  "Hey {first}, any word yet on the one you said was coming?",
  "Any update on the one you said was coming up, {first}?",
];
// …when a fresh listing of theirs came up (pool C): still a check-in, the
// listing named in passing and never judged. The 10-21 "doesn't look like a
// fixer" was said about listings the pull had rated distressed.
export const LISTING_PING_TEXTS = [
  "Hey {first}, saw your new listing on {street}. Anything else coming that needs real work?",
  "{first}, congrats on getting {street} up. Any sellers on deck who'd rather not fix up first?",
  "Saw {street} hit the market, {first}. Got anything behind it that needs a lot?",
  "Hi {first}, saw you listed {street}. Anything off-market on your end that needs work?",
  "{first}, nice to see {street} up. Any older ones coming that need a full redo?",
  "Hey {first}, saw {street} come up. Any estates or tired rentals in the works too?",
  "Saw your listing on {street}, {first}. If the next one needs too much for retail buyers, can I see it first?",
  "Hi {first}, saw {street}. Anything rougher in the pipeline?",
];
// …the same to an agent who has never written back (pool D), under 160.
export const LISTING_PING_COLD_TEXTS = [
  "Hi {first}, it's Matt. Saw your listing on {street}. Anything around {town} that needs real work?",
  "Saw {street} come up, {first}. Any sellers near {town} who'd rather not fix up first?",
  "{first}, Matt here. Got anything rougher than your new one on {street}?",
  "Hey {first}, nice listing on {street}. Any older houses coming that need a lot?",
  "Any fixers coming up behind your {street} listing, {first}?",
  "Hey {first}, Matt here. Saw your listing on {street}. Any estates or tired rentals in the works?",
  "{first}, saw {street}. Anything off-market near {town} that needs work?",
  "Hi {first}, saw your new listing on {street}. Any sellers who want to sell without fixing anything?",
];

// The 10-17 pools (pools "v1"). Matt, 2026-10-21, on the listing ping: "Hey I
// saw your listing at whatever address but it doesn't look like a fixer.
// Just wanted to check in and see if you have any other distressed
// properties on the plate."
export const LEGACY_CHECKIN_TEXTS = [
  "Hi {first}, circling back. Any fixers or distressed properties come across your desk lately?",
  "Hey {first}, hope you're doing well. Anything come across your desk lately that needs work, on or off market?",
  "Hi {first}, any fixers on your radar lately, listed or off market? Always happy to take a look.",
];
export const LEGACY_CHECKIN_COLD_TEXTS = [
  "Hi {first}, it's Matt, I fix up houses locally. Any fixers or distressed properties come across your desk lately?",
  "Hey {first}, Matt here, local guy who fixes up houses. Anything come across your desk lately that needs work, on or off market?",
  "Hi {first}, it's Matt. I'm always after houses that need some TLC. Any fixers on your radar lately, listed or off market?",
];
export const LEGACY_LISTING_PING_TEXTS = [
  "Hey {first}, saw your listing on {street}, doesn't look like a fixer. Just wanted to check in, any other distressed properties on your plate?",
  "Hi {first}, saw your listing on {street}. Not sure it needs enough work for us, but wanted to check in. Anything distressed on your plate, listed or off market?",
  "Hey {first}, noticed your listing on {street}, doesn't look like it needs much work. Just checking in, any other fixers on your plate lately?",
];
export const LEGACY_LISTING_PING_COLD_TEXTS = [
  "Hi {first}, it's Matt, I fix up houses locally. Saw your listing on {street}, doesn't look like a fixer, but any other distressed properties on your plate?",
  "Hey {first}, Matt here, I fix up houses locally. Saw your listing on {street}, probably not one for us, but anything on your plate that needs work?",
  "Hi {first}, it's Matt. Saw your listing on {street}, doesn't look like a fixer, but any other distressed properties on your plate, listed or off market?",
];

// The agent check-ins that never carry the lead line: a listing ping and the thank-you have their own one thing.
const LEAD_SKIP_REASONS = new Set(["fresh_listing", "off_market_listing", "deal_thanks"]);

export const POOL_VERSIONS = ["v1", "v2"];
const POOLS = {
  v2: { nudge: NUDGE_TEXTS, checkin: CHECKIN_TEXTS, checkinCold: CHECKIN_COLD_TEXTS, listing: LISTING_PING_TEXTS, listingCold: LISTING_PING_COLD_TEXTS, followUps: DEFAULT_FOLLOW_UP_TEXTS },
  v1: { nudge: LEGACY_NUDGE_TEXTS, checkin: LEGACY_CHECKIN_TEXTS, checkinCold: LEGACY_CHECKIN_COLD_TEXTS, listing: LEGACY_LISTING_PING_TEXTS, listingCold: LEGACY_LISTING_PING_COLD_TEXTS, followUps: LEGACY_DEFAULT_FOLLOW_UP_TEXTS },
};
/** poolsFor("v1") → the fixed check-in texts of that version (v2 unless it says v1). */
export const poolsFor = (version = "v2") => POOLS[version === "v1" ? "v1" : "v2"];

// RETIRED 2026-12-28: sent to nobody, kept so the scoreboard can name the
// texts already sent. Pierce County's first text (2026-10-26, Matt: "switch the wording slightly
// only for pierce"). The same plain shape as the saved ones, without "I'm in
// Seattle" or the "a bit of a project, or pretty turnkey?" either-or the
// 10/26 STOP analysis flagged (3.4% opt-outs), and it names where we buy. It
// goes in place of the saved first texts for a Pierce listing — a new agent's
// first text and a focus county's ping alike; every other county keeps
// what's saved in Autopilot → Agents.
export const COUNTY_OPENERS = {
  pierce: [
    "Hi {first}, saw your listing on {street} in {town}. I fix up older houses around Pierce County. Does it need much work?",
    "Hey {first}, I buy and fix up houses around {town}. Does your listing on {street} need some work?",
    "Hi {first}, it's Matt. I renovate a few houses a year in Pierce County. Is your listing on {street} a bit of a project?",
  ],
};

// RETIRED 2026-12-28, kept for the scoreboard like Pierce's above.
// The first text to an agent whose listing came down lately, sold or not (the
// recent listers, 2026-10-26, Matt: agents "who have active listings in the
// last 60-90 days"). Never "came off the market" (Matt, 2026-10-20).
// 2026-11-09: the second said "I buy houses", which our own carrier gate
// holds, so a third of these waited on the Desk; the third said "TLC".
// 2026-11-18, Matt, on the first day these went out: naming a listing and
// then only asking for another one "doesn't make sense". Ask about the
// listing we wrote about first (is it a good flip, does it need work), then
// for anything else if it isn't. One question, so it passes the voice check.
export const PAST_LISTING_TEXTS = [
  "Hi {first}, it's Matt, I fix up houses around {town}. Saw your listing at {address}. Is it a good flip, or do you have another that needs work?",
  "Hey {first}, Matt here. I fix up houses around {town}. Saw your listing at {address}. Does it need real work, or do you have another that does?",
  "Hi {first}, it's Matt. I fix up houses locally and saw your listing at {address}. Is it a good flip, or do you have another that needs work?",
];

// "SE", "NW" as people write them; listing feeds send "Se".
const DIRECTIONS_RX = /\b(?:ne|nw|se|sw)\b/gi;

/**
 * streetLine(address) → "14820 SE 172nd St"
 *
 * The street address the way Matt wrote it to Brenda: number and street, no
 * city, ZIP or unit. "" for nothing usable.
 */
export function streetLine(address = "") {
  const line = String(address || "").split(",")[0].replace(/\s+/g, " ").trim()
    .replace(/\s+(?:#|apt\.?|unit|ste\.?|suite)\s*[\w-]+$/i, "")
    .replace(DIRECTIONS_RX, (d) => d.toUpperCase());
  return /[a-z]/i.test(line) ? line : "";
}

/**
 * firstNameOf("Brenda") → "Brenda"; a company, a role or an empty name → "".
 * "BRENDA" (an ALL CAPS name in GHL) → "Brenda". 2026-11-09: 234 check-ins in
 * 60 days opened "Hi," with no name, and a GHL name that was the role
 * ("Agent") would have been greeted as one.
 */
export function firstNameOf(name = "") {
  const first = String(name || "").trim().split(/\s+/)[0] || "";
  if (!/^[a-z][a-z'’-]*$/i.test(first) || first.length < 2) return "";
  if (/^(?:llc|team|inc|the|agents?|group|realtors?|realty|brokers?|homes?|office|properties|listing)$/i.test(first)) return "";
  const word = first === first.toUpperCase() ? first.toLowerCase() : first;
  return word[0].toUpperCase() + word.slice(1);
}

// No first name: "Hi {first}, saw…" reads "Saw…", "{first}, seen…" reads
// "Seen…", and "…lately, {first}?" reads "…lately?". Until 2026-11-09 they
// read "Hi, saw…" and "…lately, ?". A text that never had the name in front
// (a lowercase email subject) keeps its first letter as written.
function withoutFirst(t) {
  const s = String(t || "");
  const front = s.replace(/^\s*(?:hi|hey|hello)\s+\{first\}\s*[,.!]?\s*/i, "").replace(/^\s*\{first\}\s*[,.!]?\s*/, "");
  const out = front
    .replace(/,\s*\{first\}(?=\s*[?.!,])/g, "")
    .replace(/\s*\{first\}/g, "");
  return front !== s ? out.replace(/^\s*([a-z])/, (_, c) => c.toUpperCase()) : out;
}

/**
 * fillTemplate(template, values) → the text, or "" when it uses a blank we
 * have nothing for. No first name: the greeting and the name come out, so a
 * text never opens "Hi," or ends ", ?".
 */
export function fillTemplate(template = "", values = {}) {
  // With a city to say we're in, a "Seattle" typed into the text is that city.
  const homed = values.home ? withHomeBlank(template) : String(template || "");
  // A house in the city we say we're in: "I'm local … around Seattle", never
  // "I'm in Seattle … around Seattle" (2026-12-28).
  const same = (v) => String(v || "").trim().toLowerCase();
  const base = values.home && same(values.home) === same(values.town) && /\{town\}/.test(homed)
    ? homed.replace(/\bI(['’])m (?:(?:local |based )?(?:here )?in \{home\}|\{home\} based)/g, "I$1m local")
    : homed;
  const t = values.first ? base.replace(/\s*\{first\}/g, ` ${values.first}`) : withoutFirst(base);
  let missing = false;
  const out = t.replace(/\{(\w+)\}/g, (_, k) => {
    const v = String(values[k] ?? "").trim();
    if (!v) missing = true;
    return v;
  });
  if (missing) return "";
  const text = out.replace(/\s+([,.?])/g, "$1").replace(/\s{2,}/g, " ").trim();
  // No first name in a text that opens or pauses on it ("{first}, got any
  // fixers coming up?", "Rough is what I'm after, {first}."): no stray comma.
  return values.first ? text : nameless(text);
}
const nameless = (text) => {
  const t = text.replace(/,(?=[.?])/g, "");
  if (!/^,/.test(t)) return t;
  const rest = t.replace(/^,\s*/, "");
  return rest.charAt(0).toUpperCase() + rest.slice(1);
};

/**
 * plainBody(text, first) → "any houses around halden that need real work lately"
 *
 * A text as words alone: lower case, the greeting and their first name gone,
 * punctuation and spaces collapsed. Two texts with the same plain body are
 * the same text to the agent, however each was greeted.
 */
export function plainBody(text = "", first = "") {
  let t = String(text || "").toLowerCase().replace(/^\s*(?:hi|hey|hello)\b[\s,]*/, "");
  const name = String(first || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  t = ` ${t.replace(/[^a-z0-9]+/g, " ").trim()} `;
  if (name) t = t.split(` ${name} `).join(" ");
  return t.trim();
}

// Which text an agent gets: the contact's variant, then the next one along
// when that one uses a blank we can't fill, or says what one of our recent
// texts to them (`prior`) already said.
function pickFilled(list, variant, values, prior = []) {
  const n = list.length;
  const start = Math.abs(Math.round(Number(variant) || 0)) % Math.max(1, n);
  const said = new Set((prior || []).map((p) => plainBody(p, values.first)).filter(Boolean));
  for (let i = 0; i < n; i++) {
    const index = (start + i) % n;
    const text = fillTemplate(list[index], values);
    if (text && !said.has(plainBody(text, values.first))) return { text, index, template: list[index] };
  }
  return null;
}

// The fixed texts this app ships and stands behind: a voice flag on one of
// these holds it like any machine text. Anything else (Matt's own saved
// texts, the v1 pools a rollback restores, the cold ladder's own check-ins)
// is advisory: flagged on the page, never blocked (shared/voice.js).
export const SHIPPED_TEXTS = new Set([
  ...NUDGE_TEXTS, ...CHECKIN_TEXTS, ...CHECKIN_COLD_TEXTS, ...LISTING_PING_TEXTS, ...LISTING_PING_COLD_TEXTS, ...LEAD_CHECKIN_TEXTS,
  ...DEFAULT_FOLLOW_UP_TEXTS, ...DAY_TWO_TEXTS, ...PAST_LISTING_TEXTS, ...Object.values(COUNTY_OPENERS).flat(),
]);
/** isShippedText(template) → true for one of the app's own v2 texts, as written. */
export const isShippedText = (template = "") => SHIPPED_TEXTS.has(String(template || ""));

// A saved first text may say the listing "has been on for a while" (Matt,
// 2026-12-28). True of a listing still up after this many days; for any other
// (newer, age unknown, off the market) that sentence is left out.
export const UP_A_WHILE_DAYS = 30;
const UP_A_WHILE_RX = /\b(?:been|sitting)\b[^.?!]*\b(?:a\s*while|a long time)\b/i;
/** withoutUpAWhile(text) → the text less any sentence saying the listing has been up a while. */
export const withoutUpAWhile = (text = "") => {
  const kept = String(text || "").split(/(?<=[.?!])\s+/).filter((x) => !UP_A_WHILE_RX.test(x)).join(" ");
  return kept || String(text || "");
};

/**
 * standardText({ kind, outbound, name, contactId, prior, pools, shift }) → { text, set, index, template } | null
 *
 * The fixed text for a cold text to a listing agent, or null when the model
 * should write it: the mode is "ai", or it's a kind of text with something
 * real to say (a turnkey seat, a house they mentioned, a deal
 * we closed together, Matt's 15).
 *
 *   outreach_open   outbound.mode "template"; one of outbound.templates
 *   outreach_nudge  outbound.mode "template"; outbound.followUps[step], or
 *                   for a step with none, NUDGE_TEXTS from the
 *                   contact's variant plus the step; a repeat rung past the
 *                   last step, outbound.checkIns in turn (the last one
 *                   COLD_LAST_RUNG_TEXTS); none of the rungs names a house
 *                   or a street
 *   agent_pulse     outbound.mode "template"; CHECKIN_TEXTS, CHECKIN_COLD_TEXTS,
 *                   or LISTING_PING_TEXTS / LISTING_PING_COLD_TEXTS when a
 *                   fresh listing of theirs came up; a focus listing
 *                   (outbound.listing.focus) one of outbound.templates
 *
 * `prior`: our last texts to them, newest first. A cold check-in never says
 * what one of them said (plainBody); it walks on to the next text.
 * `pools` is conversationAi.checkIns.pools ("v1": the 10-17 texts). `shift`
 * walks to the next variant along, the gate's answer to a fixed text that
 * would repeat one of ours (ghl-broker/reply-agent.js runProactive).
 *
 * 2026-11-09: the agent check-in picked by its place in the day's run, so an
 * agent third in line twice running heard the same text twice. With
 * `outbound.touch` (their own count of check-ins that went) it starts at
 * their contact's variant plus that count and walks past anything that
 * repeats one of our last texts or spends a "once" phrase (shared/check-in.js
 * pickVariant); `noRepeat` false starts there and stops. `goesBy` is the
 * name they go by, used before their GHL first name.
 */
export function standardText({ kind, outbound = {}, name = "", contactId = "", prior = [], pools = "v2", shift = 0, goesBy = "", noRepeat = true } = {}) {
  const o = outbound || {};
  // The recent listers' first text and its first follow-up are these fixed
  // texts in either mode: the model has no words for a house that's gone.
  // So is the check-in about a lead they said was coming (outbound.lead): one
  // line, whatever the mode, so the model's prompt stays as it was.
  const leadLine = kind === "agent_pulse" && o.lead && !o.forMatt && !LEAD_SKIP_REASONS.has(o.reason);
  if (o.mode !== "template" && !(o.pastListing && (kind === "outreach_open" || kind === "outreach_nudge")) && !leadLine) return null;
  const P = poolsFor(pools);
  const values = {
    first: firstNameOf(goesBy) || firstNameOf(name),
    // "the property" is the descriptor's stand-in when there's no address.
    address: /^the property$/i.test(String(o.address || "")) ? "" : streetLine(o.address),
    street: /^the property$/i.test(String(o.address || "")) ? "" : streetName(o.address),
    town: String(o.city || "").trim(),
    county: String(o.county || "").trim(),
    // The city we say we're in, by the listing's market (outreach-opener.js homeFor).
    home: String(o.home || "").trim() || DEFAULT_HOME,
  };
  // A follow-up or a check-in names the town on the address we texted them
  // about when the listing gave none (2026-11-09: the v2 texts name it when
  // we know it). The first text keeps to the listing's own.
  if (kind !== "outreach_open" && !values.town) values.town = parseUsAddress(String(o.address || "")).city.trim();
  // The first text carries its variant; the others follow the contact id.
  const v = (o.variant != null ? Number(o.variant) || 0 : openerVariant(contactId, 997)) + Math.max(0, Math.round(Number(shift) || 0));
  const done = (set, r) => (r ? { text: r.text, set, index: r.index, template: r.template } : null);
  // No town on record: pickFilled moves on to the line that doesn't name one.
  // Every first text is one of the saved ones (2026-12-28, Matt: "default to
  // that one for firsts"), whatever the county and whether or not the listing
  // is still up. Pierce and the recent listers had texts of their own until
  // then, which went out over the saved one: fewer replies, more STOPs. A
  // saved text with a blank we can't fill (no town) gives way to a default
  // that needs only the address.
  // "Looks like the listing has been on for a while" only goes when it has.
  const age = Number(o.listing?.dom ?? o.hookDom) || 0;
  const upAWhile = age >= UP_A_WHILE_DAYS && !o.pastListing && !o.offMarket;
  const firstText = () => {
    const saved = Array.isArray(o.templates) ? o.templates : [];
    const r = pickFilled(upAWhile ? saved : saved.map(withoutUpAWhile), v, values);
    return done("opener", r && { ...r, template: saved[r.index] });
  };
  const plainFirst = () => done("opener_default", pickFilled(DEFAULT_OPENER_EXAMPLES, v, values));
  if (kind === "outreach_open") {
    if (o.turnkey && !o.pastListing) return null;
    return firstText() || plainFirst();
  }
  if (kind === "outreach_nudge") {
    // A repeat rung (every 14 days after the last step) is a check-in, the
    // next one along each time. Until 2026-10-20 its step read as step 1, so
    // it sent follow-up 1 again.
    //
    // 2026-11-09 (Matt: the day 30, 44 and 58 texts, in his own words): the
    // last rung (`repeatMax`, day 58 on the default ladder) says it is the
    // last; otherwise the next check-in along, one that names their town
    // when we know it. None names a house or a street, not even a new
    // listing of theirs (Matt, 11-09: check-ins never reference properties).
    // None says what one of our recent texts to them said (`prior`): it walks
    // on, and a pool with nothing left falls back to the check-ins, then to
    // the model.
    if (o.repeats && !Number(o.stepIndex)) {
      const n = Math.max(1, Math.round(Number(o.repeatN) || 1));
      const list = Array.isArray(o.checkIns) && o.checkIns.length ? o.checkIns : DEFAULT_CHECK_IN_TEXTS;
      // The default list: seven of ten name the town, the other three are
      // for an agent whose town we don't have.
      const named = values.town && list.join("\n") === DEFAULT_CHECK_IN_TEXTS.join("\n") ? list.filter((t) => /\{town\}/.test(t)) : list;
      const checkIn = () => {
        const r = pickFilled(named, v + n - 1, values, prior);
        return r ? { text: r.text, set: "check_in", index: list.indexOf(named[r.index]), template: r.template } : null;
      };
      if (o.lastWord || (Number(o.repeatMax) > 0 && n >= Number(o.repeatMax))) {
        // The last text (2026-11-24): with their first name, one of the
        // four that use it; without, the one that doesn't. Never a generic
        // check-in in its place: nothing rather than "any fixers?".
        const named = COLD_LAST_RUNG_TEXTS.filter((t) => /\{first\}/.test(t) === Boolean(values.first));
        return done("cold_last", pickFilled(named.length ? named : COLD_LAST_RUNG_TEXTS, v, values, prior));
      }
      return checkIn();
    }
    // Follow-up N is the text written for step N; one with none of its own
    // (or one we can't fill) takes the pool, a step along per step, so no
    // agent gets the same follow-up twice running (2026-10-20).
    const rung = Math.max(0, (Number(o.stepIndex) || 1) - 1);
    // A recent lister's house is gone: "not sure if that listing needs
    // work" would ask about it. Their follow-ups are the plain check-ins.
    if (o.pastListing) {
      const list = Array.isArray(o.checkIns) && o.checkIns.length ? o.checkIns : DEFAULT_CHECK_IN_TEXTS;
      return done("check_in", pickFilled(list, v + rung, values));
    }
    // Day 2 is follow-up 1 as saved (2026-12-28). From 2026-11-09 it was one
    // of eight (DAY_TWO_TEXTS): the first, "circling back on {address}", drew
    // about twice the replies of the others. Pools "v1" reads the 10-26 texts
    // for the slots never changed, one per step, as before.
    const list = Array.isArray(o.followUps) && o.followUps.length ? o.followUps : DEFAULT_FOLLOW_UP_TEXTS;
    const text = pools === "v1" && list[rung] != null && list[rung] === DEFAULT_FOLLOW_UP_TEXTS[rung] ? P.followUps[rung] : list[rung];
    const own = fillTemplate(text, values);
    if (own) return { text: own, set: "follow_up", index: rung, template: text };
    return done("nudge", pickFilled(P.nudge, v + rung, values));
  }
  if (kind === "agent_pulse") {
    if (o.forMatt || o.reason === "deal_thanks" || o.reason === "off_market_listing" || o.hook?.kind === "mentioned") return null;
    const cold = o.segment === "cold" || /gone quiet/.test(String(o.segment || ""));
    // Their own count of check-ins, when the runner says it; the old run
    // position otherwise (a preview, Matt's 15).
    const pick = (pool, vals = values) => (o.touch != null
      ? pickVariant(pool, prior, contactId, (Number(o.touch) || 0) + Math.max(0, Math.round(Number(shift) || 0)), { fill: (t) => fillTemplate(t, vals), noRepeat })
      : pickFilled(pool, v, vals));
    // A lead they said was coming: asked about, by no address.
    if (leadLine) {
      const r = done("lead", pick(LEAD_CHECKIN_TEXTS));
      if (r) return r;
      if (o.mode !== "template") return null;
    }
    if (o.reason === "fresh_listing" && o.listing?.focus) {
      // A focus county's listing that has been up a while and that Zillow
      // says needs work (2026-10-26, Pierce): the first text they've had
      // from us about it, so it reads as a new agent's first text does — not
      // "doesn't look like a fixer". Nothing to fill it with: the plain
      // check-in, which names no house.
      return firstText() || plainFirst() || done("checkin_cold", pickFilled(P.checkinCold, v, values));
    }
    if (o.reason === "fresh_listing") {
      // The street name, never the house number, like the first text.
      const street = streetName(o.listing?.street || "") || values.street;
      const town = String(o.listing?.city || "").trim() || values.town;
      return done(cold ? "listing_cold" : "listing", pick(cold ? P.listingCold : P.listing, { ...values, street, town }));
    }
    return done(cold ? "checkin_cold" : "checkin", pick(cold ? P.checkinCold : P.checkin));
  }
  return null;
}

// fillTemplate squeezes whitespace, so a multi-paragraph text (an email, a
// chart sample) is filled a paragraph (and a line) at a time to keep its
// shape. "" when a blank can't be filled. A greeting line with no name to put
// in it ("Hi {first},") is left out, so a note to someone we have no first
// name for opens on its first sentence. Lived in outreach-email.js until the
// agent emails were retired (2026-11-30); the console's chart and voice
// notes still fill their samples with it.
export function fillParagraphs(text, values) {
  const out = [];
  for (const para of String(text || "").split(/\n{2,}/)) {
    const raw = para.split("\n");
    const lines = raw.map((l) => (l.trim() ? fillTemplate(l, values) : ""));
    const greetingOnly = (l) => /^\s*(?:hi|hey|hello)\s+\{first\}\s*[,.!]?\s*$/i.test(l);
    if (lines.some((l, i) => !l && raw[i].trim() && !(greetingOnly(raw[i]) && !values?.first))) return "";
    const kept = lines.filter((l, i) => l || !raw[i].trim());
    if (kept.some((l) => l.trim())) out.push(kept.join("\n"));
  }
  return out.join("\n\n").trim();
}
