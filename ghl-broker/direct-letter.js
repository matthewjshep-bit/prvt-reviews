// Only newly priced agent houses. Revalidate the original engine inputs and
// the published letter on every attempt, including the next business day.
export function directLetter(offer, so) {
  const p = offer?.pricing, u = offer?.autoUnderwrite;
  if (!so?.onClearUnderwrite || !(Date.parse(u?.startedAt) >= Date.parse(so.directGradeAFrom))) return false;
  if (!p?.live || u.basis !== "engine" || !u.passed || u.dryRun || u.grade !== "A" || p.grade !== "A"
    || !["hot","workable"].includes(p.triage) || p.moves !== 0 || offer.status !== "new" || offer.deal
    || offer.asset?.lane || (offer.asset?.type && offer.asset.type !== "sfr") || offer.sends?.length
    || !offer.pdfUrl || !offer.imageUrl || !offer.address || !offer.contactId) return false;
  const { arv, rehab, open, walkAway, listPrice, sellerNumber } = p;
  if (![arv,rehab,open,walkAway].every(n => Number.isFinite(n) && n > 0)
    || ![listPrice,sellerNumber].every(n => Number.isFinite(n) && n >= 0) || !(listPrice || sellerNumber)) return false;
  const investor = Math.round(arv * 0.70 - rehab);
  const cap = Math.min(listPrice ? listPrice * 0.90 : Infinity, sellerNumber || Infinity);
  const expected = Math.min(Math.round((investor - 30000) / 250) * 250, walkAway);
  return investor === p.investorPrice && expected === open && open <= cap
    && open === offer.cashAmount && open === offer.calc?.offers?.cash?.amount;
}
