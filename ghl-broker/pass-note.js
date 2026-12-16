import { flipMargin } from "./shared/flip-margin.js";
import { machineMayPrice } from "./shared/offer-calc.js";
// pass-note.js — the runner for shared/pass-note.js.
//
// Matt, 2026-10-19: mark a house an agent sent "We passed: <reason>" and the
// bot thanks them and says why, unless you text them first. The status route
// starts it the moment you mark (startPassNote); the 15-minute tick
// (sweepPassNotes) starts any that couldn't be yet — a reply of theirs was
// waiting on you, a deploy dropped the draft — and settles the ones a person
// answered: a note dismissed by your own text is yours, not sent again.
//
// Ids and addresses only in the logs, never a name or a message.

import { store as defaultStore } from "./store.js";
import { passNoteHouses, passNoteNotBefore, PASS_NOTE_KEEP_MS, broughtBy, BROUGHT_EVENT_TYPES } from "./shared/pass-note.js";
import { normalizeConversationAi } from "./shared/conversation-ai.js";
import { WE_PASS_REASON } from "./shared/offer-status.js";
import { houseKey } from "./shared/current-offer.js";
import { normalizePricingV2, gradeBOpen, valueHold } from "./shared/price-engine.js";

const iso = (ms) => new Date(ms).toISOString();
const ms = (v) => { const t = Date.parse(v || ""); return Number.isFinite(t) ? t : null; };

const switchedOn = (saved) => Boolean(normalizeConversationAi(saved?.conversationAi).parties?.agent?.passNote?.enabled);

async function stamp(store, offerId, patch) {
  const o = await store.getOffer(offerId).catch(() => null);
  if (!o) return;
  await store.updateOffer(o.id, { ...o, passNote: { ...(o.passNote || {}), ...patch } }).catch(() => {});
}

/**
 * startPassNote({ client, locationId, saved, store, contactId, sendsEnabled, startProactive, deps, now })
 *   → { started, draftWill, houses } | { skipped }
 *
 * One note for every house of theirs waiting on one. The houses it names are
 * stamped "drafted" with the draft once it's written; a note that couldn't be
 * started leaves them "due" for the tick.
 */
export async function startPassNote({ client, locationId, saved = {}, store = defaultStore, contactId, sendsEnabled = false, startProactive, deps = {}, now = Date.now() }) {
  if (!contactId) return { skipped: "no contact" };
  if (!switchedOn(saved)) return { skipped: "the pass note is off (Automation → Bot replies → Playbooks)" };
  const offers = await store.listOffers(locationId, { contactId, limit: 100 }).catch(() => []);
  // A quiet pass says "we couldn't get it to a number" only when an
  // underwrite made one: the offer's own, or the engine's on the house's
  // record (house_pricing). The 2026-11-09 audit: 45 said it with none.
  // Matt, 2026-12-07: with pricingV2.passSaysNumber on, a quiet pass on a house the engine priced A
  // or B, where nothing of ours went out, says the number we had: grade A's open, grade B's lower
  // one (what it would have gone at). Grade C stays unsaid.
  const pricing = normalizePricingV2(saved?.pricingV2);
  const walkAways = new Map();
  const numbers = new Map();
  for (const o of passNoteHouses(offers, { now })) {
    const full = offers.find((x) => x.id === o.offerId);
    if (!WE_PASS_REASON[o.code]?.unpriced || Number(full?.cashAmount) > 0 || typeof store.getHousePricing !== "function") continue;
    // A number nobody approved is never said, nor hinted at ("couldn't get it
    // to a number"): with automatic pricing off it's a plain pass.
    if (!machineMayPrice(saved, full?.createdAt)) continue;
    const rec = await store.getHousePricing(locationId, houseKey(o.address)).catch(() => null);
    const v2 = rec?.doc?.v2 || null;
    const w = Math.round(Number(v2?.walkAway) || 0);
    if (w > 0) walkAways.set(o.offerId, w);
    if (valueHold(v2, pricing.requireVerifiedValue) || !pricing.passSaysNumber || (full?.sends || []).length || full?.floatSentAt) continue;
    const said = v2?.grade === "A" ? Math.round(Number(v2.open) || 0) : v2?.grade === "B" ? gradeBOpen(v2, pricing) : 0;
    if (pricing.maoPct === 75 && pricing.targetFee === 15000 &&
        !(flipMargin({ arv: v2?.arv, rehab: v2?.rehab, offer: said, fee: pricing.targetFee }, saved)?.downside > 0)) continue;
    if (said > 0) numbers.set(o.offerId, said);
  }
  // Whose house each was: one our own text asked about is never thanked
  // for as sent (the pass_note prompt reads broughtBy).
  const events = (await store.listContactEvents?.(locationId, contactId, { types: BROUGHT_EVENT_TYPES, limit: 200 }).catch(() => [])) || [];
  const houses = passNoteHouses(offers, { now, walkAways, numbers })
    .map((h) => ({ ...h, broughtBy: broughtBy({ address: h.address, events, before: offers.find((x) => x.id === h.offerId)?.createdAt || null }) }));
  if (!houses.length) return { skipped: "no house you marked is waiting on a note" };
  const newest = offers.find((o) => o.id === houses.at(-1).offerId) || null;
  const r = await startProactive({
    client, locationId, saved, store, contactId, kind: "pass_note", offer: newest,
    subject: { houses, notBefore: passNoteNotBefore(houses) }, sendsEnabled,
    deps: {
      ...deps,
      onSettled: async (job) => {
        if (!job?.draftId) return;
        for (const h of houses) await stamp(store, h.offerId, { status: "drafted", draftId: job.draftId, why: "" });
      },
    },
  }).catch((e) => ({ skipped: String(e?.message || e).slice(0, 160) }));
  if (r?.skipped) {
    for (const h of houses) await stamp(store, h.offerId, { status: "due", why: String(r.skipped).slice(0, 160), triedAt: iso(now) });
    return { skipped: r.skipped, houses: houses.length };
  }
  return { started: true, houses: houses.length, jobId: r?.job?.id || null };
}

/**
 * sweepPassNotes({ client, locationId, saved, store, sendsEnabled, startProactive, deps, now }) → { contacts, started, settled }
 *
 * The tick's half. A note drafted and then dismissed (your own text, your
 * Dismiss) is yours; superseded by another note, the newer one carries it;
 * gone or past a day, it's dropped. Contacts with houses still due are
 * started again — at most a few a tick.
 */
export async function sweepPassNotes({ client, locationId, saved = {}, store = defaultStore, sendsEnabled = false, startProactive, deps = {}, now = Date.now(), limit = 10 }) {
  const out = { contacts: 0, started: 0, settled: 0 };
  if (!switchedOn(saved)) return out;
  const offers = await store.listOffers(locationId, { limit: 2000, lean: true }).catch(() => []);
  const waiting = (offers || []).filter((o) => o?.contactId && ["due", "drafted"].includes(o.passNote?.status));
  const due = new Set();
  for (const o of waiting) {
    const n = o.passNote;
    if (now - (ms(n.markedAt) ?? 0) > PASS_NOTE_KEEP_MS) { await stamp(store, o.id, { status: "off", why: "waited a day with no note sent" }); out.settled++; continue; }
    if (n.status === "due") { due.add(o.contactId); continue; }
    const d = n.draftId && store.getReplyDraft ? await store.getReplyDraft(n.draftId).catch(() => null) : null;
    if (d?.status === "sent") { await stamp(store, o.id, { status: "sent", sentAt: d.sentAt || iso(now) }); out.settled++; }
    else if (d?.status === "dismissed") { await stamp(store, o.id, { status: "yours", why: "the note was dismissed — a text of yours, or your Dismiss" }); out.settled++; }
    // Superseded, or lost with a deploy: written again.
    else if (!d || d.status === "superseded") { await stamp(store, o.id, { status: "due" }); due.add(o.contactId); }
  }
  for (const contactId of [...due].slice(0, limit)) {
    out.contacts++;
    const r = await startPassNote({ client, locationId, saved, store, contactId, sendsEnabled, startProactive, deps, now });
    if (r.started) out.started++;
  }
  return out;
}
