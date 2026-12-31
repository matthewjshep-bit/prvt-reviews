// grok-offers.js: Grok Bot's ARV and rehab, through our formula, to the agent.
//
// Matt, 2026-12-29: "price from these visual underwritten ARVs … all moving
// forward and send the offers via text + email, offer image to the agents".
// Off unless settings.grokOffers.enabled. Only drafts made since it went on, unless
// `older` is on too or a person names one (`ids`). A draft becomes a real
// offer and leaves in the same step, so no unsent number is left for the bot to
// quote. sendOfferDocs keeps its own checks: opt-outs, stops, the thread's number.
import { grokOffersOn, normalizeGrokOffers, calculateOffers } from "./shared/offer-calc.js";
import { effectiveStatus, startedByPerson } from "./shared/offer-status.js";
import { gutSignal } from "./shared/rehab-catalog.js";
import { threadPassed } from "./shared/flip-read.js";
import { floatHold } from "./shared/float-hold.js";
import { agentRuledOut, closedForQuiet } from "./shared/held-underwrites.js";
import { oneAgentsHouse, parseUsAddress } from "./shared/us-address.js";
import { listingOf } from "./shared/visual-underwrite.js";
import { capToList, overListHold, paperAlreadyOut } from "./auto-underwrite.js";
import { recordError } from "./app-errors.js";
import { MOBILE_RX, MOBILE_WHY } from "./house-turned-down.js";

const DAY = 86400000;
export const SEND_TRIES_MS = 7 * DAY;
const num = (v) => Number(String(v ?? "").replace(/[^\d.]/g, "")) || 0;
// A lot sale in their words. The formula prices a fix-up, never land.
const LAND_RX = /\b(?:development (?:sites?|propert(?:y|ies)|opportunit(?:y|ies)|potential|parcels?|lots?)|developers?|redevelop\w*|builders?|buildable|vacant (?:lots?|land)|land value|lot value|tear[\s-]?downs?)\b/i;

/**
 * underAsking(offer, grok, amount, settings) → { amount, asking } | { why }. Pure.
 *
 * Every offer stays under the asking price (Matt, 2026-12-29: 135 Olympic went out at $232,500 on a
 * $220,000 listing). The lowest ask anyone gave, Zillow's or the agent's; at most 90% of it. Our
 * number over the whole ask means the comps are off, and an ask nobody knows can't be checked: both wait for a person.
 */
export function underAsking(o, g, amount, settings = {}) {
  const { price, offMarket } = listingOf(g);
  const asks = [price, num((o.draft || o.snapshot)?.inputs?.askingPrice), num(o.autoUnderwrite?.theirAsk)].filter((x) => x > 0);
  if (!asks.length) return offMarket ? { amount, asking: 0 } : { why: "nobody knows the asking price, so it can't be checked against it" };
  const asking = Math.min(...asks);
  const over = overListHold({ cash: amount, listPrice: asking });
  if (over) return { why: over };
  const c = capToList({ cash: amount, listPrice: asking, pct: num(settings.maxOfferPctOfList) || undefined });
  return { amount: c.capped ? Math.floor(c.amount / 500) * 500 : amount, asking, ...(c.capped ? { capped: true } : {}) };
}

/** grokNumber(offer, settings) → { amount, arv, rehab, asking, capped? } | { why }. Pure. */
export function grokNumber(o, settings = {}) {
  const g = o?.draft?.grok;
  if (!g) return { why: "Grok hasn't given numbers yet" };
  if (!(g.arv > 0)) return { why: "Grok gave no ARV" };
  if (g.rehab == null) return { why: "Grok gave no rehab number" };
  const amount = Math.round(calculateOffers({ address: o.address, arv: g.arv, repairs: g.rehab }, settings).offers.cash.amount);
  if (!(amount > 0)) return { why: "the formula leaves nothing to offer" };
  const u = underAsking(o, g, amount, settings);
  return u.why ? u : { ...u, arv: g.arv, rehab: g.rehab };
}

// An offer already made goes at its own number or not at all.
export function alreadyMade(o, settings) {
  const u = underAsking(o, o.snapshot?.grok, o.cashAmount, settings);
  return u.why ? u : u.capped ? { why: "our number is too close to their asking price" } : { amount: o.cashAmount };
}

/** draftHold(offer) → why this draft isn't one the switch may price, or "". Pure. */
export function draftHold(o) {
  if (effectiveStatus(o) !== "draft" || o.deal) return "not an open draft";
  if (!o.contactId || !o.autoUnderwrite || o.autoUnderwrite.reviewOnly || o.autoUnderwrite.dryRun) return "not a house an agent named";
  if (startedByPerson(o)) return "you've started pricing it";
  if (o.underwriteModel || o.asset?.lane === "luxury" || (o.asset?.type && o.asset.type !== "sfr")) return "not a single-family fix-up";
  if (MOBILE_RX.test(`${o.draft?.grok?.notes || ""} ${o.autoUnderwrite.message || ""}`)) return MOBILE_WHY;
  const p = parseUsAddress(o.address);
  if (!p.houseNo || !p.city || !p.state) return "the address isn't complete";
  return saysLand(o.autoUnderwrite.message) ? LAND_WHY : "";
}
const LAND_WHY = "the agent described land, a teardown or a gut job";
const saysLand = (said) => LAND_RX.test(String(said || "")) || Boolean(gutSignal({ said: String(said || "") }));

/** threadHold({ drafts, events, book, offer, now }) → { why, wait } | null: what this agent's own thread says. Pure. */
export function threadHold({ drafts = [], events = [], book = [], offer, now = Date.now(), ourPassOk = false }) {
  const theirs = drafts.filter((d) => String(d?.inbound || "").trim()).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  if (!theirs.length) return { why: "they have never replied to us", wait: true };
  if (theirs[0].party !== "agent") return { why: "their last text doesn't read as an agent's" };
  // A reply nobody sent doesn't hold an offer (Matt, 2026-12-29); one about to leave goes first.
  if (theirs.some((d) => ["scheduled", "sending"].includes(d.status))) return { why: "a reply to them is on its way", wait: true };
  if (paperAlreadyOut(book, { address: offer.address, offerId: offer.id })
    || book.some((o) => o.id !== offer.id && o.status !== "draft" && o.address && oneAgentsHouse(o.address, offer.address))) return { why: "this house already has an offer or an outcome" };
  const no = parseUsAddress(offer.address).houseNo;
  if (theirs.some((d) => new RegExp(`\\b${no}\\b`).test(d.inbound) && saysLand(d.inbound))) return { why: LAND_WHY };
  if (!ourPassOk && ["pass", "closed"].includes(threadPassed({ address: offer.address, drafts })?.stage)) return { why: "the bot passed on it in the thread" };
  const ruled = agentRuledOut(events, offer.address);
  if (ruled) return { why: ruled.why };
  const held = floatHold({ drafts, address: offer.address, now });
  return held ? { why: held.why, wait: held.kind === "asked_condition" } : null;
}

/**
 * sendGrokOffers({ store, locationId, saved, deps, ids, dryRun, now }) → { sent, rows }
 *
 * deps.canSend(now) → why nothing may leave now, or ""; deps.publish(offer, numbers) → the
 * offer with its paper; deps.turnedDown(offer) → why not, or "", throwing when the thread
 * can't be read (house-turned-down.js); deps.send(offer) → sendOfferDocs' answer. `ids`: a person's
 * list, which may be older than the switch, or stopped and worth another try. One offer an agent a pass.
 */
const running = new Set();
export async function sendGrokOffers({ store, locationId, saved = {}, deps = {}, ids = null, dryRun = false, now = Date.now() }) {
  const cfg = normalizeGrokOffers(saved.grokOffers);
  if (!dryRun && !grokOffersOn(saved)) return { sent: 0, rows: [], off: true };
  if (!dryRun && running.has(locationId)) return { sent: 0, rows: [], busy: true };
  const closed = dryRun ? "" : await deps.canSend(now);
  if (closed) return { sent: 0, rows: [], closed };
  if (!dryRun) running.add(locationId);
  try {
    const all = await store.listOffers(locationId, { limit: 5000, lean: true });
    const since = Date.parse(cfg.since || "");
    const mine = all.filter((o) => (ids ? ids.includes(o.id) : cfg.older || (Number.isFinite(since) && Date.parse(o.createdAt) >= since) || o.grokOffer)
      && (effectiveStatus(o) === "draft" || ((cfg.older || ids) && closedForQuiet(o)) || (o.grokOffer && effectiveStatus(o) === "new" && (ids || !o.grokOffer.stopped) && !(o.sends || []).length)))
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    const rows = [], agents = new Set();
    let sent = 0;
    for (const lean of mine) {
      const row = { id: lean.id, address: lean.address };
      rows.push(row);
      try {
        let offer = await store.getOffer(lean.id);
        if (!offer) { row.why = "gone"; continue; }
        // Made for an agent we'd told we're passing: it goes with those words (another-look.js) or by hand, never with the ordinary text.
        if (offer.grokOffer?.anotherLook) { row.why = "it goes with the another-look text, or by hand from Offers"; continue; }
        // Closed only for going quiet: read as the draft it was, and reopened by the offer itself.
        if (closedForQuiet(offer)) { const { retired: _r, statusNote: _n, passReason: _p, passNote: _t, ...was } = offer; offer = { ...was, status: "draft" }; }
        const published = Boolean(offer.grokOffer);
        const n = published ? alreadyMade(offer, saved) : grokNumber(offer, saved);
        row.why = (published ? "" : draftHold(offer)) || n.why || "";
        if (row.why) { if (published && !dryRun) await stop(store, offer.id, row.why); continue; }
        Object.assign(row, n);
        if (published && !offer.grokOffer.stopped && now - Date.parse(offer.grokOffer.at) > SEND_TRIES_MS) { await stop(store, offer.id, "a week went by and it couldn't go"); row.why = "a week went by"; continue; }
        const [drafts, events, book] = await Promise.all([
          store.listReplyDrafts(locationId, { contactId: offer.contactId, limit: 40 }),
          store.listContactEvents(locationId, offer.contactId, { limit: 200 }),
          store.listOffers(locationId, { contactId: offer.contactId, limit: 500, lean: true }),
        ]);
        const hold = threadHold({ drafts, events, book: book.filter((o) => !closedForQuiet(o)), offer, now });
        if (hold) { row.why = hold.why; if (published && !hold.wait) await stop(store, offer.id, hold.why); continue; }
        if (!dryRun && agents.has(offer.contactId)) { row.why = "another house of theirs went first"; continue; }
        // Our own no in any words, a mobile home, a repair Grok missed. Kept on the draft until they write again.
        const heard = Math.max(0, ...drafts.filter((d) => String(d?.inbound || "").trim()).map((d) => Date.parse(d.createdAt) || 0));
        let no = Date.parse(offer.grokNo?.at || "") >= heard ? offer.grokNo : null;
        if (!no) {
          const read = await deps.turnedDown(offer);
          if (read) {
            no = { at: new Date(now).toISOString(), why: read };
            if (!dryRun) await store.updateOffer(offer.id, { ...(await store.getOffer(offer.id)), grokNo: no });
          }
        }
        if (no) { row.why = no.why; if (published) await stop(store, offer.id, no.why); continue; }
        if (dryRun) { row.go = true; continue; }
        agents.add(offer.contactId);
        if (!published) offer = await deps.publish(offer, n);
        else if (offer.grokOffer.stopped) { // a person named it: a fresh try, with a fresh week
          offer = { ...offer, grokOffer: { ...offer.grokOffer, stopped: undefined, at: new Date(now).toISOString() } };
          await store.updateOffer(offer.id, offer);
        }
        const r = await deps.send(offer);
        if (r?.ok && !r.dryRun && !r.unchanged) {
          const full = await store.getOffer(offer.id);
          await store.updateOffer(full.id, { ...full, grokOffer: { ...full.grokOffer, sentAt: new Date(now).toISOString() } });
          row.sent = r.channels; sent++;
        } else {
          row.why = r?.reason || (r?.dryRun ? "sends are off on the broker" : "already sent");
          if (!r?.dryRun && !r?.unread && !r?.threadUnread) await stop(store, offer.id, row.why);
        }
      } catch (err) {
        row.why = "it failed; see the error log";
        await recordError(store, { locationId, area: "grok-offers", err, context: { offerId: lean.id } });
      }
    }
    return { sent, rows };
  } finally { if (!dryRun) running.delete(locationId); }
}

// It stays "not sent" on Offers with the reason, for a person to send or drop.
export async function stop(store, id, why) {
  const o = await store.getOffer(id);
  if (o?.grokOffer) await store.updateOffer(id, { ...o, grokOffer: { ...o.grokOffer, stopped: String(why).slice(0, 200) } });
}
