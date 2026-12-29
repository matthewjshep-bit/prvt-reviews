// pane-model.js — what the open offer's pane leads with, and the sentences it
// says before something starts. Pure, so the buttons and the words are tested
// without the page (OfferPane.jsx, ContactPane.jsx, OfferPanel.jsx, ui.jsx).

import { fmtMoney } from "@shared/offer-calc.js";
import { DEAD_STATUSES, REVIVABLE_STATUSES, effectiveStatus, priceAgreed } from "@shared/offer-status.js";
import { houseKey } from "@shared/current-offer.js";
import { grokOf, restoredInputs } from "./offer-autosave.js";
import { needLabel } from "./needs-view.js";
import { statusWord } from "./offer-place.js";

const num = (v) => Number(String(v ?? "").replace(/[^\d.]/g, "")) || 0;
const street = (o) => String(o?.address || "").split(",")[0].trim() || "this house";

/**
 * draftFigures(offer) → { arv, repairs, asking, ours }
 * A draft's saved numbers, the ones the editor opens on (restoredInputs), so
 * the pane and the editor never show two different ARVs. 0 when not given.
 * `formula`: what the formula gave on Grok's numbers, until a person saves a price.
 */
export function draftFigures(offer) {
  const f = restoredInputs({ restore: offer, snap: offer?.draft || null });
  return { arv: num(f.arv), repairs: num(f.repairs), asking: num(f.askingPrice), ours: Number(offer?.cashAmount) || 0,
    ...(grokOf({ restore: offer, snap: offer?.draft || null })?.offer > 0 ? { formula: offer.draft.grok.offer } : {}) };
}

/**
 * draftButton(offer, settings) → { label, title } | null
 * A draft, and an offer whose number nobody has approved, have one main
 * button, and it opens the editor: the only place a house is priced and
 * checked. Null when there's nothing to price or check. Goes by the list's own
 * status word, so the row and the open offer never disagree.
 */
export function draftButton(offer, settings = null) {
  if (!offer || offer.deal) return null;
  const word = statusWord({ ...offer, supersededBy: null }, { settings });
  if (word.key === "check") return { label: word.label, title: `${word.title}. Open the offer form to check it and send it (O)` };
  if (offer.status !== "draft") return null;
  if (word.key === "needs_price") return { label: "Price this house", title: "Open the offer form to price it (O)" };
  return { label: "Review and send", title: "Open the offer form: Send is there (O)" };
}

/**
 * saidYes(offer, need) → whether they've said yes on this house: the price is
 * agreed, or the row is on Needs you as a yes. `need` is about this house
 * only: the pane passes none for another house picked beside it. Never a
 * draft (nothing went out), a deal (it's done), or a house we passed on or
 * that's gone. A yes on one that went quiet or they passed on brings it back
 * (REVIVABLE_STATUSES): the row's own yes, or a price agreed after that.
 */
export function saidYes(offer, need = null) {
  if (!offer || offer.deal || offer.status === "draft") return false;
  const status = effectiveStatus(offer);
  if (DEAD_STATUSES.has(status) && !REVIVABLE_STATUSES.has(status)) return false;
  if (need?.kind === "yes") return true;
  const agreed = priceAgreed(offer);
  if (!agreed) return false;
  return !DEAD_STATUSES.has(status) || (Date.parse(agreed.at || "") || 0) > (Date.parse(offer.statusAt || "") || Infinity);
}

/** "Send terms" when what they're waiting for is the paper, as the row says it, else "Send offer" (the reply box has its own Send). */
export const sendLabel = (need) => (need && needLabel(need) === "Send terms" ? "Send terms" : "Send offer");

/**
 * underContractLines(offer, settings) → the sentences under "Mark … under
 * contract?": what pressing yes starts (routes/offers.js promoteToDeal and
 * autoBlastOnPromote). `settings` null while they load: it says "if".
 */
export function underContractLines(offer, settings = null) {
  const price = num(offer?.contract?.fields?.price) || num(offer?.cashAmount);
  const auto = settings?.dispoAutopilot || {};
  const lines = [`It becomes a deal${price ? ` at ${fmtMoney(price)}` : ""}. You check the price, our fee and the dates next.`];
  if (!settings) lines.push("If deal texts are on, buyers who fit are queued a text about it, the first about 10 minutes later.");
  else if (auto.autoBlastOnPromote === true) lines.push("Every buyer who fits is queued a text about it, the first about 10 minutes later. You can stop them on the deal.");
  else lines.push("No buyer is texted until you press Find buyers on the deal.");
  if (auto.showings?.askAgentOnPromote === true) lines.push("The agent is texted to ask for a walkthrough time.");
  lines.push("Their GoHighLevel contact gets a tag and a note.");
  return lines;
}

/**
 * isBareDraft(row) → a draft with nothing out yet: no letter, no sends, no
 * deal. Only that is deleted as a draft; anything else is the offer, and the
 * delete has to say it means one (api.js deleteOffer { offer: true }).
 */
export const isBareDraft = (o) => Boolean(o) && o.status === "draft" && !o.pdfUrl && !(o.sends || []).length && !o.deal;

/** deleteLines(offer) → { title, text } for the delete confirm. A live deal says so first. */
export function deleteLines(offer) {
  const where = street(offer);
  if (offer?.deal) return { title: `Delete the deal on ${where}?`, text: "This is a deal, not just an offer: its price, dates, buyers and documents go too. You can't undo it." };
  if (isBareDraft(offer)) return { title: `Delete the draft on ${where}?`, text: "Its numbers and comps go with it. You can't undo it." };
  return { title: `Delete the offer on ${where}?`, text: "Its letter and documents go with it. You can't undo it. To close it and keep the record, use Status instead." };
}

/**
 * letterHeldLine(offer, held) → the hold in plain words: "we texted 645K, but
 * this offer says $590,000". `held` is paperHeldNow's answer; its reason is
 * ours (shared/current-offer.js paperCheck), and one that doesn't read this
 * way is shown as it is.
 */
export function letterHeldLine(offer, held) {
  const texted = held?.amount > 0 ? fmtMoney(held.amount) : String(held?.reason || "").match(/\bwe (?:last )?texted (\$?\d[\d.,]*[KM]?)\b/i)?.[1] || "";
  const ours = Number(offer?.cashAmount) || 0;
  if (!texted || !ours) return held?.reason || "the number needs settling first.";
  return `we texted ${texted}, but this offer says ${fmtMoney(ours)}.${held.amount > 0 ? "" : " It waits until you change our offer or send it yourself."}`;
}

/* ---------- a reply that names an old number of ours (2026-12-16 walk) ---------- */

// Dollar amounts as people write them: $300,000, 300000, 300k, $312.5K.
// A street number or a zip is too short to be one.
const AMOUNT_RX = /\$?\b(\d{1,3}(?:,\d{3})+|\d{6,7}|\d{2,4}(?:\.\d{1,3})?\s?[kK])(?![\d,A-Za-z])/g;
const amountsIn = (text) => [...String(text || "").matchAll(AMOUNT_RX)]
  .map((m) => { const t = m[1].replace(/[,\s]/g, ""); return /k$/i.test(t) ? Math.round(parseFloat(t) * 1000) : Number(t); })
  .filter((n) => n >= 10000);
const thousands = (n) => Math.round(n / 1000);

/**
 * oldNumberIn(text, offer) → { said, ours } | null — the text names a number
 * that was ours on this house before a re-quote or a hand re-price
 * (`revisions[].from`, `requotes[].from`), and not the one we have now.
 * Read only: the bot's draft is never changed, the box just says so.
 */
export function oldNumberIn(text, offer) {
  const ours = Math.round(Number(offer?.cashAmount) || 0);
  if (!ours) return null;
  const old = new Set([...(offer.revisions || []), ...(offer.requotes || [])]
    .map((r) => Math.round(Number(r?.from) || 0)).filter((n) => n > 0 && thousands(n) !== thousands(ours)).map(thousands));
  if (!old.size) return null;
  const said = amountsIn(text);
  // It names ours too ("we moved from 300 to 322"): it knows.
  if (said.some((n) => thousands(n) === thousands(ours))) return null;
  const stale = said.find((n) => old.has(thousands(n)));
  return stale ? { said: stale, ours } : null;
}

/**
 * replyGate(text, offer, confirmed) → { warn, ready } — whether Send may go.
 * A text with an old number of ours says so, and goes on the second press of
 * Send with the same words (`confirmed` is the text the first press saw).
 */
export function replyGate(text, offer, confirmed = null) {
  const old = oldNumberIn(text, offer);
  if (!old) return { warn: "", ready: true };
  return { warn: `This says ${fmtMoney(old.said)}, an old number of ours. Our offer is now ${fmtMoney(old.ours)}. Change it, or press Send again to send it as written.`, ready: confirmed === text };
}

/** draftOffer(draft, offers) → the offer the bot's draft is about: by id, else by its house, else the one open. */
export function draftOffer(draft, offers = []) {
  const list = (offers || []).filter(Boolean);
  const byId = draft?.offerId ? list.find((o) => o.id === draft.offerId) : null;
  if (byId) return byId;
  const key = draft?.propertyAddress ? houseKey(draft.propertyAddress) : "";
  if (key) return list.find((o) => !o.supersededBy && houseKey(o.address || "") === key) || null;
  return list[0] || null;
}

/** A plain left click: the app takes it in place. Cmd, Ctrl, Shift or the middle button keeps the link. */
export const isPlainClick = (e) => !e.defaultPrevented && !e.button && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
