// offer-form-lines.js — what the offer form says about the work in front of you: the repair guide,
// what Send still needs, where the number sits against a buyer's, and what hasn't saved yet.
// Pure, so the words are tested without the form.

import { fmtMoney } from "@shared/offer-calc.js";
import { rehabBand } from "@shared/rehab-catalog.js";
import { namesAHouse } from "./offer-autosave.js";

const num = (v) => Number(String(v ?? "").replace(/[^\d.]/g, "")) || 0;
const k = (n) => Math.round(n / 1000);

/** repairGuideLine(sqft) → Matt's repair ranges for a house this size, or "" until the size is known. */
export function repairGuideLine(sqft) {
  const band = rehabBand(num(sqft));
  if (!band) return "";
  const range = ([lo, hi]) => `$${k(lo)}–${k(hi)}k`;
  return `For ${band.label}: light ${range(band.light)}, medium ${range(band.medium)}, heavy ${range(band.heavy)}+, full gut $${k(band.gut[0])}k+`;
}

/**
 * scopeOnFile({ scope, repairs, contingency }) → { line, differs } for an offer that carries an
 * itemized list from before 2026-12-16, or null. `differs`: the repairs typed are more than 10%
 * away from the list, with or without its contingency.
 */
export function scopeOnFile({ scope = [], repairs = "", contingency = 10 } = {}) {
  if (!scope.length) return null;
  const total = scope.reduce((s, l) => s + (Number(l.cost) || 0), 0);
  const typed = num(repairs);
  const near = (x) => Math.abs(typed - x) <= x * 0.1;
  return {
    line: `Itemized repairs on file: ${scope.length} item${scope.length === 1 ? "" : "s"}, ${fmtMoney(total)}`,
    differs: typed > 0 && !near(total) && !near(total * (1 + num(contingency) / 100)),
  };
}

/**
 * sendNeeds({ model, priced, hasLetter, address, reachable, repairs, typedOffer, seller })
 *   → what Send is waiting for, in words, or "" when it can go.
 *
 * Blank repairs price the house as if it needed no work, so a comps offer asks for a number once,
 * before its first letter. A saved 0 reopens blank, so an offer that has a letter isn't asked.
 */
export function sendNeeds({ model = "comps", priced = false, hasLetter = false, address = "", reachable = false, repairs = "", typedOffer = "", seller = false } = {}) {
  if (!priced) {
    if (model === "lot") return "Add a sold teardown to see the offer.";
    return model === "comps" ? "Enter an ARV and repairs to see your offer." : "Finish the numbers above to see the offer.";
  }
  if (!namesAHouse(address)) return "Add the house number and street to send.";
  if (!reachable) return `Pick the ${seller ? "seller" : "agent"} in step 1 (or enter a phone) to send.`;
  if (model === "comps" && !hasLetter && !num(typedOffer) && !String(repairs ?? "").trim()) return "Add a repair number to send. Type 0 if it needs no work.";
  return "";
}

/** buyerLine({ noFee, over }) → the most a buyer pays, and where our offer plus our fee sits against it. */
export function buyerLine({ noFee = 0, over = 0 } = {}) {
  const gap = Math.round(over);
  const where = gap > 0 ? `${fmtMoney(gap)} over it` : gap < 0 ? `${fmtMoney(-gap)} under it` : "right at it";
  return `A buyer pays up to ${fmtMoney(noFee)} · offer + our fee is ${where}`;
}

/** signedMoney(n) → "$4,200" or "−$4,200", for a profit that can run negative. */
export const signedMoney = (n) => (n < 0 ? `−${fmtMoney(-n)}` : fmtMoney(n));

/** saveHint({ row, address, hasWork }) → what the form still needs before it saves itself, or "". */
export function saveHint({ row = null, address = "", hasWork = false } = {}) {
  if (row) return "";
  if (!namesAHouse(address)) return "Add a house number and street and it saves by itself";
  return hasWork ? "" : "Add a number or comps and it saves by itself";
}

/** publishError(error) → { title, detail }: why the letter wasn't made, so nothing went out. */
export function publishError(error) {
  const detail = String(error?.message || "");
  return Number(error?.status) >= 500
    ? { title: "Not sent. The letter couldn't be made. Try again.", detail }
    : { title: "Not sent.", detail };
}
