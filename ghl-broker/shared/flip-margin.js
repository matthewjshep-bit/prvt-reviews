// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// Internal buyer economics. Keep the actual purchase fixed in both scenarios.
import { effectiveSettings, estimateHolding } from "./offer-calc.js";

export function flipMargin({ arv, rehab, offer, fee }, settings = {}) {
  if (![arv, rehab, offer, fee].every(Number.isFinite) || arv <= 0 || rehab < 0 || offer <= 0 || fee < 0) return null;
  const s = effectiveSettings(settings);
  const purchase = offer + fee;
  const buy = purchase * Math.max(0, Number(s.buyClosingPct)) / 100;
  function profit(resale, repairs) {
    const selling = resale * Math.max(0, Number(s.sellingCostPct)) / 100;
    const carry = estimateHolding({ purchase, repairs, arv }, s).total;
    return Math.round(resale - purchase - repairs - selling - buy - carry);
  }
  const base = profit(arv, rehab);
  const downside = profit(arv * 0.95, rehab * 1.15);
  return Number.isFinite(base) && Number.isFinite(downside) ? { purchase, base, downside } : null;
}
