// Only newly priced agent houses. Revalidate the original engine inputs and
// the published letter on every attempt, including the next business day.
import { normalizePricingV2 } from "./shared/pricing-v2-settings.js";
import { supportedValue } from "./renovated-sales.js";
import { gradeBOpen, valueHold } from "./shared/price-engine.js";
import { rehabGuide } from "./shared/rehab-guide.js";
import { flipMargin } from "./shared/flip-margin.js";

export function directLetter(offer, so, settings = {}) {
  const p = offer?.pricing, u = offer?.autoUnderwrite;
  if (!so?.onClearUnderwrite || !(Date.parse(u?.startedAt) >= Date.parse(so.directGradeAFrom))) return false;
  if (u.reviewOnly || u.factCheck || !p?.live || u.basis !== "engine" || !u.passed || u.dryRun || u.grade !== p.grade || !["A","B"].includes(p.grade)
    || !["hot","workable"].includes(p.triage) || p.moves !== 0 || offer.status !== "new" || offer.deal
    || offer.asset?.lane || (offer.asset?.type && offer.asset.type !== "sfr") || offer.sends?.length
    || !offer.pdfUrl || !offer.imageUrl || !offer.address || !offer.contactId) return false;
  const { arv, rehab, open, walkAway, listPrice, sellerNumber } = p;
  if (![arv,rehab,open,walkAway].every(n => Number.isFinite(n) && n > 0)
    || ![listPrice,sellerNumber].every(n => Number.isFinite(n) && n >= 0) || !(listPrice || sellerNumber)) return false;
  const s = normalizePricingV2(settings.pricingV2);
  // Fail closed if unrelated settings edits change the agreed pricing policy.
  const current = s.maoPct === 75 && s.targetFee === 15000;
  const legacy = s.maoPct === 70 && s.targetFee === 30000;
  if (!(current || legacy) || s.minFee !== 15000 || s.maxPctOfList !== 90) return false;
  const investor = Math.round(arv * (s.maoPct / 100) - rehab);
  const cap = Math.min(listPrice ? listPrice * 0.90 : Infinity, sellerNumber || Infinity);
  if (current) {
    if (walkAway !== Math.floor(Math.min(investor - s.minFee, cap) / 250) * 250) return false;
    if (!(flipMargin({ arv, rehab, offer: open, fee: s.targetFee }, settings)?.downside > 0)) return false;
  }
  const expected = Math.min(Math.round((investor - s.targetFee) / 250) * 250, walkAway);
  let opening = expected;
  const supported = supportedValue(offer.snapshot, offer.address);
  if (current && (!supported || arv>supported*1.03 ||
      !(flipMargin({arv:Math.min(arv,supported),rehab,offer:open,fee:s.targetFee},settings)?.downside>0))) return false;
  if (p.grade === "B") {
    if (!(Date.parse(u.startedAt) >= Date.parse(so.directGradeBFrom)) || !current ||
        !s.liveA || s.liveB !== "live" || s.gradeBOpenPct !== 10 || p.lowerOpenPct !== 10 ||
        p.engineOpen !== expected || !Array.isArray(p.misses) || p.misses.length !== 1 ||
        !["arv","rehab"].includes(p.misses[0]) || valueHold(p,s.requireVerifiedValue)) return false;

    const repairs = p.misses[0] === "rehab"
      ? Math.max(rehab, rehabGuide(offer.snapshot.subjectInfo.sqft,"Heavy").reference) : rehab;
    if (!(flipMargin({arv:Math.min(arv,supported),rehab:repairs,offer:open,fee:s.targetFee},settings)?.downside > 0)) return false;
    opening = gradeBOpen({grade:"B",open:expected},s);
  }
  return investor === p.investorPrice && opening === open && open <= cap
    && open === offer.cashAmount && open === offer.calc?.offers?.cash?.amount;
}
