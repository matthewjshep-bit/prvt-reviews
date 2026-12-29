// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// contact-record.js — the vocabulary and arithmetic of a person's record.
//
// The app is the system of record for every agent and investor: what they
// like and don't, their buy box, every deal and offer worked, why they said
// no. GoHighLevel's contact custom fields are a DIGEST rendered from this —
// they keep exactly the semantics they have today (so workflows, tags and
// filters keep working) but they are no longer where the truth lives. A
// 2,000-character ledger that drops its oldest lines cannot be a complete
// record; this can.
//
// Two shapes:
//
//   an EVENT   one thing that happened, typed, dated, with a dedupe key so a
//              replay (a backfill, a webhook that fired twice, a ledger line
//              and a direct record of the same action) is a no-op.
//   a FACT     one thing we know, with where we learned it and when. Facts
//              live as { key: [entries] } on the profile; the newest entry
//              is the current value for a scalar key, and the whole list is
//              the value for a list key.
//
// Everything here is pure. The I/O — writing to the store, projecting the
// digest into GHL — is ghl-broker/contact-record.js. Both the console and
// the broker import this file, so the drawer labels an event with the same
// words the broker recorded it under.

import { STATUS_HISTORY_PHRASE } from "./offer-status.js";
import { PROPERTY_TYPES, BUYER_FUNDING } from "./buybox.js";
import { PASS_REASON_LABEL } from "./conversation-ai.js";
// USPS-normalised ("Avenue" is "Ave"): the dossier's notion of "same property".
// Deliberately NOT the event dedupe key, which must stay byte-compatible with
// mergeHistory's own normalisation.
import { addressKey as propertyKey, sameHouse } from "./us-address.js";

/* ---------- vocabulary ---------- */

export const EVENT_TYPES = [
  "offer_sent", "offer_revised", "offer_countered", "offer_passed", "offer_we_passed", "offer_unavailable", "offer_no_response", "offer_accepted",
  "realm_yes", "realm_no",
  "deal_promoted", "deal_stage",
  "investor_evaluating", "investor_committed", "investor_passed", "feedback",
  "blast_sent", "dataroom_sent", "dataroom_viewed",
  // The follow-up clock's claim AND its record. Written before the draft is
  // started, so the unique dedupe key is what stops two ticks nudging the
  // same person twice. Deliberately not a LEDGER_TYPE: our own reminder to
  // ourselves is not deal history.
  "follow_up_sent",
  // The first cold text to a listing agent went out — from the app, so the
  // outreach ladder has something to count from.
  "outreach_sent",
  // An address that waited in the underwrite queue past the daily cap and
  // left it without running (auto-underwrite.js drainUnderwriteQueue). Today
  // shows it until the house is priced.
  "underwrite_dropped",
  // An underwrite run, start to finish (ghl-broker/auto-underwrite.js): the
  // address is known and it's running, it held (data.held, the reasons), it
  // priced the house (data.cashAmount, arv, repairs), or it threw. Jobs live
  // in memory; these are what's left of them, and what Slack hears (2026-10-24).
  "underwrite_started", "underwrite_held", "underwrite_done", "underwrite_failed",
  // The price watch (ghl-broker/price-watch.js): the listing went pending or
  // sold, and — since 2026-09-29 — came back on the market.
  "listing_off_market", "listing_back_on_market",
  // The agent's own clock (shared/agent-pulse.js). `agent_pulse_sent` is the
  // day's claim, written before the draft; `agent_pulse_texted` is the text
  // actually going; a claim that drafted nothing is voided so the seat and the
  // listing come back. `listing_pinged` keeps a listing to one text, ever.
  // `agent_pulse_joined`: the day an agent who wrote back joined the pool by
  // their reply alone; their first check-in is spread from it.
  "agent_pulse_sent", "agent_pulse_texted", "agent_pulse_voided", "listing_pinged", "listing_ping_voided", "agent_pulse_joined",
  // A check-in that waits instead of going (shared/check-in.js routeCheckIn,
  // 2026-11-09): data { kind, why, until, route, permanent? }. The agent
  // check-in reads it and isn't due again before `until`.
  "checkin_skipped",
  // A GHL workflow the app put them in or took them out of (conversation
  // actions), so the pulse knows who a drip already has.
  "workflow_enrolled", "workflow_left",
  // We asked an agent for off-market houses, in a text that went (bot or
  // you) — the next ask waits a month (shared/off-market.js).
  "offmarket_asked",
  // A new agent was put into a GHL outreach workflow by id — GHL sends the
  // texts, so this is the only record the app has that we reached out.
  // data.kind "first" (the import) or "followup" (outreach-followup.js).
  "outreach_enrolled",
  // They replied, so the app took them out of that outreach workflow.
  "outreach_left",
  // The app's first text to an agent the import created didn't happen
  // (refused, failed or held); the next sweep tries again (routes/outreach.js).
  "outreach_open_skipped",
  // A first text started for an imported agent nobody had ever texted (the
  // never-texted pass, routes/outreach.js): the claim, so no run starts a
  // second one, and what a lost one is retried from.
  "outreach_open_queued",
  // The day-2 introduction email was queued for an agent who hadn't answered
  // our first text: the claim, one per agent, ever. The agent emails were
  // retired 2026-11-30; the types stay so the emails already on a record read.
  "outreach_email_queued",
  // An email went with a 14-day check-in to a cold agent (the same file):
  // the claim, one per agent per check-in day.
  "checkin_email_queued",
  // The check-in between deals was started for this buyer (buyer-pulse.js).
  // Written BEFORE the draft, so it is also the claim: one per buyer per day,
  // and the clock the next one counts from.
  "pulse_sent",
  // A check-in that drafted nothing gives its claim back (buyer-pulse.js).
  "pulse_voided",
  // The check-in actually went (reply-agent.js sendReplyDraft): what "two in
  // a row with no answer" counts, never the claim (2026-10-05).
  "pulse_texted",
  // The walkthrough texts (ghl-broker/showing-sweep.js): the reminder the
  // afternoon before and the follow-up after. Each is its own claim, one per
  // buyer per window, written before the draft.
  "showing_reminder_sent", "showing_followup_sent",
  // The bot (or a person) put a call or a visit on the calendar.
  "call_booked",
  "call_summary", "text_summary", "note",
  // The gatekeeper line (ghl-broker/gatekeeper-sweep.js): a step claimed
  // before its draft is written (data.step, data.hookKey), the draft actually
  // going, and their answer — which stops the machine for good.
  "gatekeeper_queued", "gatekeeper_sent", "gatekeeper_replied",
  // The lot finder (ghl-broker/lot-finder.js): a text claimed, gone, and the
  // owner's answer, which stops the machine and puts a call on the Desk.
  "lot_owner_queued", "lot_owner_sent", "lot_owner_replied",
  // Where Matt has an interested owner on the Luxury page (shared/seller-leads.js).
  "lot_owner_stage",
  // A text a person typed on Today's work pane (ghl-broker/hand-reply.js).
  // The words are in GHL's thread, not here.
  "hand_reply",
  // A deal Matt texted a buyer himself (hand-reply.js with a deal's offerId,
  // or the ledger backfill): who already has the deal reads it with
  // blast_sent (shared/buyer-score.js DEAL_SENT_TYPES).
  "deal_hand_sent",
  // A deal post-mortem was written to the record (by the machine or by hand).
  "post_mortem_built",
  // A loan recorded on a property they bought — from a borrower list. What the
  // Dispositions page reads for where an investor buys and how.
  "property_financed",
  // An email with them in Matt's Gmail (ghl-broker/gmail-sync.js), read-only.
  // The words are kept, short, so the reply agent knows what already went by
  // email; the key is the Gmail message id.
  "email_received", "email_sent",
  "enrich_run", "tag_added", "tag_removed",
  // The Tier 1 list (shared/tier-one.js): a house passed or kicked off it,
  // or an agent added to it; and a GHL card the app moved (data.from/to).
  "tier1_passed", "tier1_kicked", "tier1_added", "ghl_stage_moved",
  // A GHL card's stage a person set in the app (the companion window): theirs,
  // like a drag in GHL, so the offers don't move it back (shared/ghl-stages.js).
  "ghl_stage_set",
  "subject_property_set", "fact_learned", "fact_removed", "import", "agent_estimate", "property_details",
  // A house they named in a text, address or not (shared/mentioned-houses.js):
  // data.sellerAsk, data.note, data.needsAddress.
  "house_mentioned",
  // The safety net gave a house its row (ghl-broker/house-net.js): never twice.
  "house_logged",
  // Someone else they pointed us to for a house (shared/mentioned-houses.js
  // referralMention): data.name, data.brokerage, data.relation, data.phone.
  "referral_mentioned",
  // Stop / Pause and Resume on the work pane (shared/bot-hold.js): while a
  // stop holds, nothing goes to them by itself. data.until ends a pause.
  "drive_stopped", "drive_resumed",
  // Check in less / normal / more with them (data.pace).
  "cadence_set",
  // They texted STOP, or GHL has them on DND (reply-agent markUnsubscribed).
  "unsubscribed",
  // Matt's contact card went to them in its own text (shared/contact-card.js).
  "contact_card_sent",
  // Their phone answered with an auto-reply naming another number to text
  // (shared/brush-offs.js autoReplyNumber): our texts aren't reaching them.
  "texts_elsewhere",
  // An agent offered to work together on terms — a list-back, being our
  // buyer's agent, a fee, their deal list (shared/partner-terms.js).
  "partner_terms",
  // An agent offered a showing on a live house (2026-10-15): held for Matt.
  "showing_offered",
  // They asked for a call or a walkthrough, or named a time (2026-11-10,
  // shared/call-words.js): data { intent, wants, when? }. The bot never books
  // or promises one; Slack pings Matt (Needs Matt).
  "call_wanted",
  // An email address they texted us (shared/contact-email.js). Saved: GHL's
  // email field now has it (data.email, data.previous). Offered: they gave
  // one GHL can't take as is — a different one is on file, or another
  // contact has it — so Today asks you (data.email, data.current, data.why).
  "email_saved", "email_offered",
  // A call went to GHL's Manual Actions for Matt to dial (ghl-broker/ghl-calls.js):
  // the day's claim, written first; a GHL write that failed; a call taken back
  // out of the workflow because its reason was gone. data.claimKey ties them.
  "ghl_call_queued", "ghl_call_failed", "ghl_call_withdrawn",
  // A second look at a strong past offer actually went (shared/second-look.js):
  // our same number, once more. How many a house has had reads these.
  "second_look_sent",
  // The committed buyer passed, went back to looking, or came off the deal,
  // and the deal is under contract again (shared/offer-status.js reopenAfterBackOut).
  "investor_backed_out",
  // A text or email of ours GHL marked failed (ghl-broker/delivery-watch.js,
  // shared/delivery.js): data.code, class, kind, channel, draftId, answer.
  // A blocked deal text's one retry, claimed per buyer per deal.
  "send_failed", "send_retried",
  // A text to a number we had as dead arrived after all: the strikes before
  // it stop counting (shared/delivery.js numberDead).
  "phone_ok",
  // A cold agent's follow-up actually went (reply-agent.js sendReplyDraft):
  // which text, at which step, for the text scoreboard (2026-11-09).
  "outreach_nudge_sent",
  // A text or email of theirs reached the webhook (ghl-broker/reply-agent.js
  // recordInbound, 2026-11-09), written before any reply job starts: the
  // channel and GHL's message id, never the words. The duplicate check across
  // a restart, the boot pass and the reply counts read it.
  "inbound_received",
];

export const EVENT_LABEL = {
  offer_sent: "we offered", offer_revised: "we revised our offer", offer_countered: "they countered",
  offer_passed: "they passed on our offer", offer_we_passed: "we passed on the property", offer_unavailable: "the house is no longer available", offer_no_response: "no response to our offer", offer_accepted: "they accepted our offer",
  realm_yes: "number was in the realm", realm_no: "number was not in the realm",
  underwrite_dropped: "an underwrite left the queue without running",
  underwrite_started: "an underwrite started", underwrite_held: "an underwrite held for you", underwrite_done: "an underwrite priced the house", underwrite_failed: "an underwrite failed",
  listing_off_market: "the listing went off the market", listing_back_on_market: "the listing came back on the market",
  agent_pulse_sent: "a check-in was started", agent_pulse_texted: "we checked in", agent_pulse_voided: "a check-in drafted nothing",
  agent_pulse_joined: "joined the agent check-in",
  checkin_skipped: "a check-in waited",
  listing_pinged: "we asked about their listing", listing_ping_voided: "a listing text drafted nothing",
  workflow_enrolled: "added to a GHL workflow", workflow_left: "taken out of a GHL workflow",
  offmarket_asked: "we asked about off-market houses",
  deal_promoted: "under contract", deal_stage: "deal stage changed",
  investor_evaluating: "evaluating the deal", investor_committed: "committed buyer", investor_passed: "passed on the deal",
  feedback: "feedback on the deal", row_feedback: "you told the bot what it should have done",
  blast_sent: "deal blasted to them", dataroom_sent: "dataroom link sent", dataroom_viewed: "opened the dataroom",
  call_summary: "call", text_summary: "text conversation", note: "note",
  enrich_run: "AI enrichment ran", tag_added: "tag added", tag_removed: "tag removed",
  tier1_passed: "passed on it from Tier 1", tier1_kicked: "taken off Tier 1", tier1_added: "put on Tier 1", ghl_stage_moved: "GHL card moved", ghl_stage_set: "you moved their GHL card",
  subject_property_set: "subject property set", fact_learned: "learned about them", fact_removed: "fact removed",
  import: "imported", agent_estimate: "agent's own take", property_details: "property details", house_mentioned: "they named a house", house_logged: "a house they named, logged", referral_mentioned: "they named someone with a house",
  follow_up_sent: "we followed up",
  outreach_sent: "we reached out about their listing",
  outreach_enrolled: "added to an outreach workflow",
  outreach_left: "taken out of the outreach workflow (they replied)",
  outreach_open_skipped: "our first text didn't go — tried again next run",
  outreach_open_queued: "first text started (they'd never been texted)",
  outreach_email_queued: "introduction email queued",
  checkin_email_queued: "check-in email queued",
  gatekeeper_queued: "gatekeeper note queued", gatekeeper_sent: "gatekeeper note sent", gatekeeper_replied: "gatekeeper answered",
  lot_owner_queued: "lot owner text queued", lot_owner_sent: "lot owner text sent", lot_owner_replied: "lot owner answered", lot_owner_stage: "seller lead updated",
  pulse_sent: "checked in between deals",
  pulse_voided: "a check-in drafted nothing",
  pulse_texted: "we checked in between deals",
  showing_reminder_sent: "reminded them about the walkthrough", showing_followup_sent: "followed up after the walkthrough",
  call_booked: "call booked",
  hand_reply: "you texted them",
  deal_hand_sent: "you texted them the deal",
  post_mortem_built: "post-mortem written",
  property_financed: "financed a property",
  email_received: "they emailed us",
  email_sent: "we emailed them",
  drive_stopped: "you stopped the bot", drive_resumed: "the bot is back on", cadence_set: "you changed how often we check in",
  unsubscribed: "they unsubscribed",
  contact_card_sent: "we sent our contact card",
  texts_elsewhere: "an auto-reply says their texts go to another number",
  partner_terms: "they offered to work together",
  showing_offered: "they offered a showing",
  call_wanted: "they asked for a call or a walkthrough",
  email_saved: "their email saved to GHL", email_offered: "they gave an email to check",
  ghl_call_queued: "a call went to GHL's Manual Actions", ghl_call_failed: "a call couldn't go to GHL", ghl_call_withdrawn: "a call was taken back out of GHL",
  second_look_sent: "we asked once more at our same number",
  investor_backed_out: "backed out as the buyer, so the deal is selling again",
  send_failed: "our message didn't arrive", send_retried: "the blocked deal text was queued once more without the link",
  phone_ok: "a text reached their phone again",
  outreach_nudge_sent: "we followed up on our first text",
  inbound_received: "their message came in",
};

// Lucide icon names — the drawer resolves them; the broker never needs to.
export const EVENT_ICON = {
  offer_sent: "Send", offer_revised: "RefreshCw", offer_countered: "ArrowLeftRight", offer_passed: "XCircle", offer_we_passed: "Undo2", offer_unavailable: "CircleSlash",
  offer_no_response: "Clock", offer_accepted: "CheckCircle2",
  realm_yes: "ThumbsUp", realm_no: "ThumbsDown",
  deal_promoted: "FileSignature", deal_stage: "Milestone",
  investor_evaluating: "Eye", investor_committed: "Handshake", investor_passed: "XCircle", feedback: "MessageSquareQuote",
  blast_sent: "Megaphone", dataroom_sent: "FolderOpen", dataroom_viewed: "Eye",
  call_summary: "Phone", text_summary: "MessageSquare", note: "StickyNote",
  enrich_run: "Sparkles", tag_added: "Tag", tag_removed: "Tag",
  tier1_passed: "XCircle", tier1_kicked: "CircleSlash", tier1_added: "CheckCircle2", ghl_stage_moved: "ArrowLeftRight", ghl_stage_set: "ArrowLeftRight",
  subject_property_set: "Crosshair", fact_learned: "Lightbulb", fact_removed: "Eraser", import: "Download", agent_estimate: "Calculator", property_details: "ClipboardList", house_mentioned: "Home", house_logged: "Home", referral_mentioned: "Handshake",
  follow_up_sent: "BellRing",
  property_financed: "Landmark",
  outreach_sent: "Send",
  outreach_enrolled: "Workflow",
  outreach_left: "LogOut",
  outreach_open_skipped: "Clock",
  outreach_open_queued: "Send",
  outreach_email_queued: "Mail",
  checkin_email_queued: "Mail",
  gatekeeper_queued: "Mail", gatekeeper_sent: "Send", gatekeeper_replied: "MessageCircle",
  lot_owner_queued: "Mail", lot_owner_sent: "Send", lot_owner_replied: "MessageCircle", lot_owner_stage: "Tag",
  pulse_sent: "BellRing",
  pulse_voided: "Clock",
  pulse_texted: "BellRing",
  showing_reminder_sent: "CalendarCheck", showing_followup_sent: "MessageSquare",
  call_booked: "CalendarCheck",
  hand_reply: "MessageSquare",
  deal_hand_sent: "Megaphone",
  post_mortem_built: "ClipboardCheck",
  email_received: "Mail",
  email_sent: "Mail",
  underwrite_dropped: "Clock",
  underwrite_started: "Calculator", underwrite_held: "Clock", underwrite_done: "CheckCircle2", underwrite_failed: "XCircle",
  listing_off_market: "XCircle",
  listing_back_on_market: "RefreshCw",
  agent_pulse_sent: "BellRing", agent_pulse_texted: "MessageSquare", agent_pulse_voided: "Clock", agent_pulse_joined: "BellRing",
  checkin_skipped: "Clock",
  listing_pinged: "Crosshair", listing_ping_voided: "Clock",
  workflow_enrolled: "Workflow", workflow_left: "LogOut",
  offmarket_asked: "Crosshair",
  drive_stopped: "CirclePause", drive_resumed: "CirclePlay", cadence_set: "Gauge",
  unsubscribed: "UserX",
  contact_card_sent: "Contact",
  texts_elsewhere: "CircleSlash",
  partner_terms: "Handshake",
  showing_offered: "Home",
  call_wanted: "Phone",
  email_saved: "AtSign", email_offered: "AtSign",
  ghl_call_queued: "Phone", ghl_call_failed: "CircleSlash", ghl_call_withdrawn: "Undo2",
  second_look_sent: "RefreshCw",
  investor_backed_out: "Undo2",
  send_failed: "CircleSlash", send_retried: "RefreshCw",
  phone_ok: "CheckCircle2",
  outreach_nudge_sent: "Send",
  inbound_received: "MessageCircle",
};

export const SOURCES = ["conversation", "call", "sweep", "operator", "import", "offer", "deal", "dataroom", "blast", "gmail"];
export const SOURCE_LABEL = {
  conversation: "from a text", call: "from a call", sweep: "AI sweep", operator: "entered by hand",
  import: "imported", offer: "from an offer", deal: "from a deal", dataroom: "dataroom", blast: "blast", gmail: "from Gmail",
  "our word": "from our own text",
};
// The sources the drawer colours violet: something the AI inferred rather
// than something a person stated or a record produced.
export const AI_SOURCES = new Set(["conversation", "call", "sweep"]);

// Keys map 1:1 to the GHL custom fields they project into, so the digest is
// a rendering, not a translation. `cap` is a COUNT of entries — the record
// never drops a fact for length; `ghlMax` is the character cap the digest
// keeps, unchanged from what mergeFacts always applied.
export const FACT_KEYS = {
  personal_details:      { kind: "list",   party: "both",     cap: 60, ghlMax: 1500, label: "About them" },
  agent_market_area:     { kind: "list",   party: "agent",    cap: 40, ghlMax: 600,  label: "Areas they work" },
  buybox_areas:          { kind: "list",   party: "investor", cap: 40, ghlMax: 600,  label: "Areas they buy" },
  buybox_exclusions:     { kind: "list",   party: "investor", cap: 40, ghlMax: 500,  label: "Must-haves / dealbreakers" },
  buybox_property_types: { kind: "list",   party: "investor", cap: 10, ghlMax: 200,  label: "Property types", values: PROPERTY_TYPES },
  buybox_price_min:      { kind: "scalar", party: "investor", cap: 20, number: true, label: "Price min" },
  buybox_price_max:      { kind: "scalar", party: "investor", cap: 20, number: true, label: "Price max" },
  buybox_lot_min:        { kind: "scalar", party: "investor", cap: 20, number: true, label: "Lot size min" },
  rehab_appetite:        { kind: "scalar", party: "investor", cap: 20, label: "Rehab appetite", values: ["cosmetic_only", "moderate", "heavy", "full_gut"] },
  subject_property:      { kind: "scalar", party: "agent",    cap: 20, label: "Subject property" },
  brokerage:             { kind: "scalar", party: "agent",    cap: 5,  label: "Brokerage" },
  suggested_next_action: { kind: "scalar", party: "both",     cap: 20, label: "Next action" },
  last_convo_summary:    { kind: "scalar", party: "both",     cap: 20, ghlMax: 500, label: "Last conversation" },
  // How often they asked us to check in, in days: "every 2–3 months" is 75,
  // "you're on my email list" 90 (shared/brush-offs.js cadenceRequest). The
  // agent check-in waits at least this long. App-only: no GHL field.
  checkinEvery:          { kind: "scalar", party: "agent",    cap: 20, days: true, ghl: false, label: "Check in every (days)" },
  // How a buyer wants deals (shared/contact-email.js, 2026-10-15): "email"
  // sends every deal by email as well as the text. App-only; the GHL tag
  // dispo-deals-by-email mirrors it. Turned off by writing "text", never by
  // removing it, so a tombstone can't stop them asking again.
  deals_by:              { kind: "scalar", party: "investor", cap: 20, ghl: false, label: "Deals go by", values: ["email", "text"] },
  // How a buyer pays (2026-11-09): what they said, filed by the reply when a
  // buyer names it (shared/buybox.js fundingSaid) and by Add to buy box from
  // a read. Shown on the deal's buyer row. App-only: no GHL field.
  buyer_funding:         { kind: "scalar", party: "investor", cap: 20, ghl: false, label: "How they pay", values: BUYER_FUNDING },
  // The name they go by (2026-11-09): "call me Kate", or texts signed with a
  // short form of their GHL first name. Every fixed text and every prompt's
  // name line uses it before the GHL name (shared/check-in.js goesBySaid).
  // App-only: no GHL field.
  goes_by:               { kind: "scalar", party: "both",     cap: 20, ghl: false, label: "Goes by" },
};
export const factKeysFor = (party) =>
  Object.keys(FACT_KEYS).filter((k) => FACT_KEYS[k].party === "both" || FACT_KEYS[k].party === party);

/* ---------- ledger lines: the same normalisation mergeHistory uses ---------- */

// These two are byte-for-byte the halves of mergeHistory's dedupe key in
// ghl-broker/enrich.js. They have to be: an event recorded live from a ledger
// line and the same line read back by a backfill must land on one key.
export const addressKey = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
export const eventKey = (s) => String(s || "").toLowerCase().split(/[—–-]/)[0].trim();

const dateOf = (iso) => {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(iso || ""));
  return m ? m[1] : "";
};

/**
 * parseHistoryLine(line) → { date, address, event, note } | null
 *
 * The inverse of enrich.js historyLine: `YYYY-MM-DD | address | event — note`.
 * A note may itself contain dashes ("Price too high: no meat - at 498"), so
 * the split is on the FIRST em dash with spaces, which is what historyLine
 * writes; a stray hyphen in the event word is left alone. An undated line
 * (`????-??-??`) parses with an empty date.
 */
export function parseHistoryLine(line) {
  const parts = String(line || "").split("|").map((p) => p.trim());
  if (parts.length < 3) return null;
  const date = dateOf(parts[0]);
  const address = parts[1] || "";
  const rest = parts.slice(2).join(" | ");
  const dash = rest.indexOf(" — ");
  const event = (dash >= 0 ? rest.slice(0, dash) : rest).trim();
  const note = dash >= 0 ? rest.slice(dash + 3).trim() : "";
  if (!event) return null;
  return { date, address, event, note };
}

const STAGE_WORDS = { "under contract": "under_contract", "buyer found": "buyer_found", assigned: "assigned", closed: "closed", "fell through": "fell_through" };
const PHRASE_TO_STATUS = Object.fromEntries(Object.entries(STATUS_HISTORY_PHRASE).map(([k, v]) => [v, k]));

/**
 * ledgerEventType(eventPhrase, party) → { type, data }
 *
 * What kind of event a ledger phrase was. The phrases are the ones the
 * broker writes today (routes/offers.js, the twelve appendDealHistory
 * sites); anything it doesn't recognise is kept as a `note` so nothing is
 * lost, only untyped.
 */
export function ledgerEventType(eventPhrase, party = "agent") {
  const p = String(eventPhrase || "").trim();
  const low = p.toLowerCase();
  const money = /\$[\d,]+(?:\.\d+)?/.exec(p)?.[0] || "";
  if (/^we offered\b/.test(low)) return { type: "offer_sent", data: money ? { amountText: money } : {} };
  if (/^we revised our offer\b/.test(low)) return { type: "offer_revised", data: money ? { amountText: money } : {} };
  if (PHRASE_TO_STATUS[low]) return { type: `offer_${PHRASE_TO_STATUS[low]}`, data: {} };
  if (low === "number in the realm") return { type: "realm_yes", data: {} };
  if (low === "number not in the realm") return { type: "realm_no", data: {} };
  if (party === "investor") {
    if (low === "evaluating" || low === "sent") return { type: "investor_evaluating", data: {} };
    if (low === "committed") return { type: "investor_committed", data: {} };
    if (low === "passed") return { type: "investor_passed", data: {} };
    if (low === "feedback") return { type: "feedback", data: {} };
  }
  if (low === "under contract") return { type: "deal_promoted", data: { stage: "under_contract" } };
  if (STAGE_WORDS[low]) return { type: "deal_stage", data: { stage: STAGE_WORDS[low] } };
  return { type: "note", data: {} };
}

// The phrase an event renders to in a ledger. Where the event came from a
// ledger line (or from appendDealHistory, which has the line) the original
// phrase is kept in data.phrase so the round trip is exact; otherwise the
// type's canonical phrase is used — the same words the broker writes.
export function eventPhrase(ev) {
  const d = ev?.data || {};
  if (d.phrase) return d.phrase;
  switch (ev?.type) {
    case "offer_sent": return d.amountText ? `we offered ${d.amountText}` : STATUS_HISTORY_PHRASE.sent;
    case "offer_revised": return d.amountText ? `we revised our offer to ${d.amountText}` : "we revised our offer";
    case "offer_countered": return STATUS_HISTORY_PHRASE.countered;
    case "offer_passed": return STATUS_HISTORY_PHRASE.passed;
    case "offer_we_passed": return STATUS_HISTORY_PHRASE.we_passed;
    case "offer_unavailable": return STATUS_HISTORY_PHRASE.unavailable;
    case "offer_no_response": return STATUS_HISTORY_PHRASE.no_response;
    case "offer_accepted": return STATUS_HISTORY_PHRASE.accepted;
    case "realm_yes": return "number in the realm";
    case "realm_no": return "number not in the realm";
    case "deal_promoted": return "under contract";
    case "deal_stage": return String(d.stage || "").replace(/_/g, " ");
    case "investor_evaluating": return "evaluating";
    case "investor_committed": return "committed";
    case "investor_passed": return "passed";
    case "feedback": return "feedback";
    default: return EVENT_LABEL[ev?.type] || String(ev?.type || "");
  }
}

// Which events belong in the *_deal_history digest. Everything else is real
// but was never a ledger line — a tag, a dataroom view, a fact — and putting
// it there would change what GHL shows.
const LEDGER_TYPES = new Set([
  "offer_sent", "offer_revised", "offer_countered", "offer_passed", "offer_we_passed", "offer_unavailable", "offer_no_response", "offer_accepted",
  "realm_yes", "realm_no", "deal_promoted", "deal_stage",
  "investor_evaluating", "investor_committed", "investor_passed", "feedback",
]);
export function ledgerEvents(events = [], party = null) {
  return events.filter((e) => LEDGER_TYPES.has(e?.type) && (!party || !e.party || e.party === party) && (e.data?.phrase || e.address));
}

export function eventToHistoryLine(ev) {
  const date = ev?.data?.undated ? "????-??-??" : (dateOf(ev?.at) || "????-??-??");
  const note = String(ev?.data?.note || "").trim();
  return `${date} | ${String(ev?.address || "unknown property").trim()} | ${eventPhrase(ev)}${note ? ` — ${note}` : ""}`;
}

/**
 * eventDedupeKey(ev) → string | null
 *
 * One scheme for live writes and backfill, so they converge on the same row.
 * Address-bearing events key on the day, the address and the phrase — the
 * same two halves mergeHistory dedupes on, plus the date, because "we
 * offered" on two different days is two events even though the digest would
 * show one. Ref-bearing events key on the ref. A manual note has no key:
 * each one is real.
 */
export function eventDedupeKey(ev) {
  const t = ev?.type;
  const d = ev?.data || {};
  const day = dateOf(ev?.at);
  if (t === "note") return null;
  if (LEDGER_TYPES.has(t) && ev.address) return `ev:${day}:${addressKey(ev.address)}:${eventKey(eventPhrase(ev))}`;
  if (t === "text_summary" || t === "call_summary") return ev.ref ? `${t}:${ev.ref}` : null;
  if (t === "dataroom_sent") return ev.ref ? `dataroom_sent:${ev.ref}` : null;
  if (t === "dataroom_viewed") return ev.ref ? `dataroom_viewed:${ev.ref}:${Number(d.viewCount) || 1}` : null;
  if (t === "blast_sent") return `blast_sent:${addressKey(ev.address || d.tag || "")}:${day}`;
  if (t === "enrich_run") return ev.ref ? `enrich_run:${ev.ref}` : null;
  if (t === "tag_added" || t === "tag_removed") return d.tag ? `${t}:${String(d.tag).toLowerCase()}:${day}` : null;
  if (t === "subject_property_set") return ev.address ? `subject_property_set:${addressKey(ev.address)}:${day}` : null;
  // One take per property per day; a restated number the same day is a correction, not a second event.
  if (t === "agent_estimate") return ev.address ? `agent_estimate:${addressKey(ev.address)}:${day}` : null;
  // Details arrive one answer at a time across a thread; each draft's
  // contribution is its own event, keyed to the draft.
  if (t === "property_details") return ev.ref && ev.address ? `property_details:${addressKey(ev.address)}:${ev.ref}` : null;
  if (t === "fact_learned" || t === "fact_removed") return d.key ? `${t}:${d.key}:${String(d.value || "").toLowerCase().trim()}` : null;
  if (t === "import") return ev.ref ? `import:${ev.ref}` : null;
  return ev.ref ? `${t}:${ev.ref}` : null;
}

export function eventFromLedgerLine(line, { party = "agent", source = "import", ref = null, at = null } = {}) {
  const p = parseHistoryLine(line);
  if (!p) return null;
  const { type, data } = ledgerEventType(p.event, party);
  const ev = {
    party, type, source, ref,
    at: p.date ? `${p.date}T12:00:00.000Z` : (at || new Date().toISOString()),
    address: p.address === "unknown property" ? "" : p.address,
    // An undated line gets a timestamp so it can be ordered, but stays
    // undated on the way back out — inventing a date would be lying.
    data: { ...data, phrase: p.event, ...(p.note ? { note: p.note } : {}), ...(p.date ? {} : { undated: true }) },
  };
  ev.dedupeKey = eventDedupeKey({ ...ev, address: p.address });
  if (!ev.address) ev.address = p.address; // keep "unknown property" so the round trip is exact
  return ev;
}

/**
 * renderLedger(events, { maxChars }) → string
 *
 * The digest, rendered the way mergeHistory would merge these same lines
 * into an empty field: chronological by date, one line per address+event
 * (first wins), oldest dropped when over budget. Byte-identical to
 * mergeHistory("", lines) — the broker's test asserts it.
 */
export function renderLedger(events = [], { maxChars = 2000 } = {}) {
  const lines = [...events].sort((a, b) => String(a.at || "").localeCompare(String(b.at || ""))).map(eventToHistoryLine);
  const seen = new Set();
  const out = [];
  for (const line of lines) {
    const parts = line.split("|").map((p) => p.trim());
    const k = `${addressKey(parts[1] || parts[0])}|${eventKey(parts[2] || "")}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(line);
  }
  out.sort((a, b) => dateOf(a).localeCompare(dateOf(b)));
  while (out.length > 1 && out.join("\n").length > maxChars) out.shift();
  return out.join("\n").slice(0, maxChars);
}

/* ---------- facts ---------- */

const norm = (v) => String(v == null ? "" : v).trim();
const lower = (v) => norm(v).toLowerCase();
const REMOVED_CAP = 100;

function coerceValue(key, value) {
  const def = FACT_KEYS[key];
  if (!def) return "";
  let v = norm(value);
  if (!v) return "";
  if (def.number) {
    const n = Number(v.replace(/[$,\s]/g, ""));
    return Number.isFinite(n) && n > 0 ? String(Math.round(n)) : "";
  }
  if (def.days) {
    const n = Math.round(Number(v.replace(/[^\d.]/g, "")));
    return Number.isFinite(n) && n >= 7 && n <= 365 ? String(n) : "";
  }
  if (def.values) {
    v = v.toLowerCase().replace(/[\s-]+/g, "_");
    return def.values.includes(v) ? v : "";
  }
  return v.slice(0, key === "last_convo_summary" ? 500 : 300);
}

/**
 * addFact(facts, key, { value, source, at, ref }) → { facts, added }
 *
 * Pure: returns a new facts doc. A list key unions (case-insensitive) and
 * drops its oldest past the count cap; a scalar key appends only when the
 * value differs from the newest, so its history is the sequence of changes.
 * A value the operator removed stays removed: reconcile and backfill can't
 * bring it back, because the tombstone in `_removed` is consulted first.
 */
export function addFact(facts, key, { value, source = "operator", at = new Date().toISOString(), ref = null } = {}) {
  const def = FACT_KEYS[key];
  const v = coerceValue(key, value);
  const base = facts && typeof facts === "object" ? facts : {};
  if (!def || !v) return { facts: base, added: false };
  const removed = new Set((base._removed?.[key] || []).map(lower));
  if (removed.has(lower(v))) return { facts: base, added: false };
  const list = Array.isArray(base[key]) ? base[key] : [];
  if (def.kind === "list") {
    if (list.some((e) => lower(e.value) === lower(v))) return { facts: base, added: false };
  } else if (list.length && lower(list[list.length - 1].value) === lower(v)) {
    return { facts: base, added: false };
  }
  const next = [...list, { value: v, source, at, ref }];
  while (next.length > def.cap) next.shift();
  return { facts: { ...base, [key]: next }, added: true };
}

export function removeFact(facts, key, value) {
  const base = facts && typeof facts === "object" ? facts : {};
  const v = lower(value);
  if (!FACT_KEYS[key] || !v) return { facts: base, removed: false };
  const list = Array.isArray(base[key]) ? base[key] : [];
  const kept = list.filter((e) => lower(e.value) !== v);
  const tomb = [...new Set([...(base._removed?.[key] || []).map(lower), v])].slice(-REMOVED_CAP);
  return {
    facts: { ...base, [key]: kept, _removed: { ...(base._removed || {}), [key]: tomb } },
    removed: kept.length !== list.length,
  };
}

// { key: string[] } for list keys, { key: string } for scalar keys — what the
// contact is understood to be right now.
export function currentFacts(facts) {
  const out = {};
  for (const [key, def] of Object.entries(FACT_KEYS)) {
    const list = Array.isArray(facts?.[key]) ? facts[key] : [];
    if (!list.length) continue;
    out[key] = def.kind === "list" ? list.map((e) => e.value) : list[list.length - 1].value;
  }
  return out;
}
export const factsEmpty = (facts) => Object.keys(currentFacts(facts)).length === 0;

// The value the GHL field would carry: a list joined the way mergeFacts
// joins, a scalar as is.
export function renderFactField(facts, key) {
  const cur = currentFacts(facts)[key];
  if (cur == null) return "";
  return Array.isArray(cur) ? cur.join(", ") : String(cur);
}
// A custom-field record shaped view of the facts — what normalizeBuybox and
// the prompt's field renderers already read.
export function factsAsCustom(facts) {
  const out = {};
  for (const key of Object.keys(FACT_KEYS)) {
    const v = renderFactField(facts, key);
    if (v) out[key] = v;
  }
  return out;
}

/**
 * factsFromCustom(custom, party, { source, at, ref }) → [{ key, value, source, at, ref }]
 *
 * A GHL contact's fields, read back as facts. List fields split on the same
 * separators mergeFacts joins on, so a field this code wrote yields the same
 * entries it was written from.
 */
export function factsFromCustom(custom = {}, party = "agent", { source = "import", at = new Date().toISOString(), ref = null } = {}) {
  const out = [];
  for (const key of factKeysFor(party)) {
    if (FACT_KEYS[key].ghl === false) continue;
    const raw = custom?.[key];
    if (raw == null || norm(raw) === "") continue;
    const def = FACT_KEYS[key];
    const values = def.kind === "list" ? String(raw).split(/[,;\n]/).map((x) => x.trim()).filter(Boolean) : [norm(raw)];
    for (const value of values) {
      if (coerceValue(key, value)) out.push({ key, value, source, at, ref });
    }
  }
  return out;
}

/* ---------- events derived from app records (the backfill's app pass) ---------- */

const money = (n) => {
  const v = Math.round(Number(n) || 0);
  return v > 0 ? `$${v.toLocaleString("en-US")}` : "";
};
const feedbackPhrase = (said) =>
  (said?.note ? `${PASS_REASON_LABEL[said.code] || said.code}: ${said.note}` : PASS_REASON_LABEL[said?.code] || "").slice(0, 200);
const withKey = (ev) => ({ ...ev, dedupeKey: eventDedupeKey(ev) });

/**
 * offerEvents(offer) → events for the agent AND every investor on its deal
 *
 * Reproduces exactly the lines the broker's twelve appendDealHistory sites
 * write for the same records, so an event derived here from an offer and
 * one recorded live as that offer moved land on the same dedupe key.
 */
export function offerEvents(offer) {
  if (!offer?.id) return [];
  const out = [];
  const address = offer.address || "";
  const agent = offer.contactId || "";
  const base = { offerId: offer.id, address, source: "offer", ref: offer.id };
  const push = (contactId, party, ev) => { if (contactId) out.push(withKey({ contactId, party, ...base, ...ev })); };

  // The number we sent, and every revision of it.
  const firstAmount = offer.revisions?.length ? offer.revisions[0].from : offer.cashAmount;
  if (offer.createdAt && money(firstAmount)) {
    push(agent, "agent", { type: "offer_sent", at: offer.createdAt, data: { amountText: money(firstAmount), amount: Math.round(Number(firstAmount)) } });
  }
  for (const r of offer.revisions || []) {
    if (r?.ts && money(r.to)) push(agent, "agent", { type: "offer_revised", at: r.ts, data: { amountText: money(r.to), amount: Math.round(Number(r.to)), from: Math.round(Number(r.from) || 0) } });
  }
  // What the agent said about it.
  for (const h of offer.statusHistory || []) {
    if (!h?.status || !h.ts || !STATUS_HISTORY_PHRASE[h.status]) continue;
    // The counter's number rides in `data` and NOWHERE ELSE. offer_countered
    // is a LEDGER_TYPE whose dedupe key is built from eventPhrase(), and that
    // phrase is the constant STATUS_HISTORY_PHRASE.countered regardless of
    // data — so the key here is identical to the one the live write already
    // made, and a backfill lands on that row instead of beside it. Put the
    // amount in the phrase and every key forks: the whole counter history
    // duplicates, once, silently. (Contrast offer_revised above, whose phrase
    // has always carried its money — so it is consistent either way.)
    const amount = Math.round(Number(h.amount) || 0);
    push(agent, "agent", { type: `offer_${h.status}`, at: h.ts, data: {
      ...(h.note ? { note: String(h.note).slice(0, 200) } : {}),
      ...(amount ? { amount, amountText: money(amount) } : {}),
    } });
  }
  if (offer.realm?.ts) {
    push(agent, "agent", { type: offer.realm.answer === "yes" ? "realm_yes" : "realm_no", at: offer.realm.ts, data: offer.realm.note ? { note: String(offer.realm.note).slice(0, 120) } : {} });
  }
  const deal = offer.deal;
  if (!deal) return out;
  const dealBase = { dealId: offer.id, source: "deal" };
  // Its life as a deal.
  const stages = deal.stageHistory?.length ? deal.stageHistory : [{ stage: deal.stage, ts: deal.createdAt }];
  stages.forEach((s, i) => {
    if (!s?.stage || !s.ts) return;
    if (i === 0 || s.stage === "under_contract") push(agent, "agent", { ...dealBase, type: "deal_promoted", at: s.ts, data: { stage: "under_contract" } });
    else push(agent, "agent", { ...dealBase, type: "deal_stage", at: s.ts, data: { stage: s.stage, ...(s.stage === "fell_through" && deal.fellThroughReason ? { note: deal.fellThroughReason } : {}), ...(s.stage === "fell_through" && deal.fellThroughCode ? { code: deal.fellThroughCode } : {}) } });
  });
  // Every buyer's standing on it.
  for (const inv of deal.investors || []) {
    if (!inv?.contactId) continue;
    const status = inv.status === "sent" ? "evaluating" : inv.status;
    const when = inv.updatedAt || inv.addedAt || deal.updatedAt;
    if (inv.addedAt && status !== "evaluating") {
      push(inv.contactId, "investor", { ...dealBase, type: "investor_evaluating", at: inv.addedAt, data: {} });
    }
    if (["evaluating", "committed", "passed"].includes(status) && when) {
      const note = status === "passed" && inv.reason ? feedbackPhrase(inv.reason) : "";
      push(inv.contactId, "investor", { ...dealBase, type: `investor_${status}`, at: when, data: { ...(note ? { note } : {}), ...(inv.reason?.code ? { code: inv.reason.code, reasonNote: inv.reason.note || "" } : {}) } });
    }
  }
  for (const f of deal.feedback || []) {
    if (!f?.contactId || !f.ts) continue;
    push(f.contactId, "investor", { ...dealBase, type: "feedback", at: f.ts, data: { note: feedbackPhrase(f), code: f.code, reasonNote: f.note || "" } });
  }
  return out;
}

// What a reply draft tells us happened: the conversation itself, and the
// lines the model filed while drafting.
export function draftEvents(draft) {
  if (!draft?.id || !draft.contactId) return [];
  const out = [];
  const party = draft.party === "investor" ? "investor" : draft.party === "agent" ? "agent" : null;
  const base = { contactId: draft.contactId, party, source: "conversation", ref: draft.id };
  if (draft.summary) {
    out.push(withKey({ ...base, type: "text_summary", at: draft.createdAt || draft.updatedAt, address: draft.propertyAddress || "",
      data: { summary: String(draft.summary).slice(0, 500), intent: draft.intent || "", inbound: String(draft.inbound || "").slice(0, 300) } }));
  }
  for (const line of draft.profileUpdates?.learned || []) {
    const m = /^history:\s*(.+)$/.exec(String(line));
    if (m && party) {
      const ev = eventFromLedgerLine(/^\d{4}-\d{2}-\d{2}/.test(m[1]) ? m[1] : `${dateOf(draft.createdAt)} | ${m[1]}`, { party, source: "conversation", ref: draft.id });
      if (ev) out.push({ ...ev, contactId: draft.contactId });
    }
    const s = /^subject property:\s*(.+)$/.exec(String(line));
    if (s) out.push(withKey({ ...base, type: "subject_property_set", at: draft.createdAt, address: s[1].trim(), data: {} }));
  }
  return out;
}
// The facts a draft learned, in the words the row showed.
export function draftFacts(draft) {
  if (!draft?.id) return [];
  const at = draft.createdAt || new Date().toISOString();
  const out = [];
  const areasKey = draft.party === "investor" ? "buybox_areas" : "agent_market_area";
  for (const line of draft.profileUpdates?.learned || []) {
    // These two carry their value in the head: "buys up to $400,000".
    const band = /^buys (from|up to)\s+(.+)$/.exec(String(line).trim());
    if (band) { out.push({ key: band[1] === "from" ? "buybox_price_min" : "buybox_price_max", value: band[2], source: "conversation", at, ref: draft.id }); continue; }
    const [head, ...rest] = String(line).split(":");
    const body = rest.join(":").trim();
    if (!body) continue;
    const list = (key) => body.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean).forEach((value) => out.push({ key, value, source: "conversation", at, ref: draft.id }));
    switch (head.trim()) {
      case "personal": list("personal_details"); break;
      case "areas": list(areasKey); break;
      case "types": list("buybox_property_types"); break;
      case "must-haves": list("buybox_exclusions"); break;
      case "rehab": out.push({ key: "rehab_appetite", value: body.replace(/\s+/g, "_"), source: "conversation", at, ref: draft.id }); break;
      case "subject property": out.push({ key: "subject_property", value: body, source: "conversation", at, ref: draft.id }); break;
      default: break;
    }
  }
  return out;
}

export function inviteEvents(invite, { address = "" } = {}) {
  if (!invite?.id || !invite.contactId) return [];
  const out = [];
  const base = { contactId: invite.contactId, party: "investor", source: "dataroom", ref: invite.id, address, offerId: invite.offerId || null };
  const sent = invite.sentAt || invite.createdAt;
  if (sent) out.push(withKey({ ...base, type: "dataroom_sent", at: sent, data: {} }));
  if (invite.firstViewedAt) out.push(withKey({ ...base, type: "dataroom_viewed", at: invite.firstViewedAt, data: { viewCount: 1 } }));
  if (invite.lastViewedAt && Number(invite.viewCount) > 1 && invite.lastViewedAt !== invite.firstViewedAt) {
    out.push(withKey({ ...base, type: "dataroom_viewed", at: invite.lastViewedAt, data: { viewCount: Number(invite.viewCount) } }));
  }
  return out;
}

/* ---------- the dossier on one property ---------- */

// What we want to know about a property before it goes to underwriting, in
// the order a colleague would ask. `label` is how the drawer and the outbox
// name it; `ask` is how the prompt names what's still missing.
//
// `core` fields are what the bot asks for, one at a time, in this order: what
// the seller is hoping to get, then their timeline — the things that move a
// house toward an offer. `nice` fields are filed when an agent volunteers
// them but never asked for.
// Until 2026-10-21 the condition, the work and the agent's own ARV and rehab
// were the asks, and agents got "what would you budget for the work?" on
// nearly every reply, often right after telling us the work. Matt: they push
// back, "you're the flipper, do the analysis yourself" — and we do. The one
// gut check (shared/flip-read.js QUALIFY_ASKS) says whether it's flip
// material; past that, what they say about the work is filed, never asked.
export const PROPERTY_DETAIL_FIELDS = [
  { key: "condition", label: "Condition", ask: "the overall condition", priority: "nice" },
  { key: "workNeeded", label: "Work needed", ask: "what work it needs", priority: "nice" },
  // ARV and rehab are one take — "worth 600 done, 80 of work" — so they share
  // an askGroup and the dossier reports them as one gap.
  { key: "arv", label: "Their ARV", ask: "what they think it's worth fixed up", number: true, priority: "nice", askGroup: "take" },
  { key: "rehab", label: "Their rehab", ask: "what they'd budget for the work", number: true, priority: "nice", askGroup: "take" },
  { key: "sellerAsk", label: "Seller wants", ask: "what the seller is hoping to get", number: true, priority: "core" },
  { key: "timeline", label: "Timeline", ask: "the seller's timeline", priority: "core" },
  { key: "occupancy", label: "Occupancy", ask: "whether it's vacant or occupied", values: ["vacant", "owner_occupied", "tenant", "unknown"], priority: "nice" },
];
export const CORE_DETAIL_FIELDS = PROPERTY_DETAIL_FIELDS.filter((f) => f.priority === "core");

export function normalizePropertyDetails(p) {
  if (!p || typeof p !== "object") return null;
  const out = {};
  for (const f of PROPERTY_DETAIL_FIELDS) {
    if (f.key === "arv" || f.key === "rehab") continue;   // those ride on agent_estimate
    const v = p[f.key];
    if (v == null || v === "") continue;
    if (f.number) { const n = Math.round(Number(String(v).replace(/[$,\s]/g, "")) || 0); if (n > 0) out[f.key] = n; continue; }
    if (f.values) { const e = String(v).toLowerCase().replace(/[\s-]+/g, "_"); if (f.values.includes(e) && e !== "unknown") out[f.key] = e; continue; }
    const t = String(v).trim().slice(0, 200);
    if (t) out[f.key] = t;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * propertyDossier(events, address) → { address, have: {key: {value, at}}, missing: [field] }
 *
 * Everything we've been told about one property, newest answer per field,
 * from every property_details and agent_estimate event on it — and the
 * fields still blank, so the next reply can ask for exactly one of them.
 */
export function propertyDossier(events = [], address) {
  const k = propertyKey(address);
  if (!k) return null;
  const have = {};
  // Street-level match, not the full key: Shelley Elenbaas' 100k rehab read
  // (2026-09-21) was filed under "161st Court NE, Redmond, WA" and the rerun
  // looked it up under "161st Ct NE, Redmond, WA 98052" — same house, one
  // ZIP apart — so the underwriter never saw her number and held again.
  const onHouse = (a) => propertyKey(a) === k || sameHouse(a, address);
  const mine = events.filter((e) => e?.address && onHouse(e.address) && (e.type === "property_details" || e.type === "agent_estimate"))
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  for (const e of mine) {
    const d = e.data || {};
    if (e.type === "agent_estimate") {
      if (d.arv) have.arv = { value: d.arv, at: e.at };
      if (d.rehab) have.rehab = { value: d.rehab, at: e.at };
      continue;
    }
    for (const f of PROPERTY_DETAIL_FIELDS) if (d[f.key] != null && d[f.key] !== "") have[f.key] = { value: d[f.key], at: e.at };
  }
  const missing = PROPERTY_DETAIL_FIELDS.filter((f) => !have[f.key]);
  // One line per question to ask: grouped fields collapse, and a group with
  // either half answered is not asked again — "what would you budget" after
  // they've given an ARV reads as a follow-up, and the model can do that on
  // its own.
  const seen = new Set();
  const asks = missing.filter((f) => {
    const g = f.askGroup || f.key;
    if (seen.has(g)) return false;
    seen.add(g);
    return !f.askGroup || !PROPERTY_DETAIL_FIELDS.some((o) => o.askGroup === f.askGroup && have[o.key]);
  });
  return { address, have, missing, asks };
}

/* ---------- drawer helpers ---------- */

export function groupByDay(events = [], timeZone = "America/Los_Angeles") {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const groups = new Map();
  for (const ev of events) {
    let day = "";
    try { day = fmt.format(new Date(ev.at)); } catch { day = dateOf(ev.at) || "unknown"; }
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day).push(ev);
  }
  return [...groups.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([day, list]) => ({ day, events: list }));
}
