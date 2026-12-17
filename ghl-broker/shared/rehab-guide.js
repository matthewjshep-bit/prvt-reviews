// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// Shadow comparison only. Use the manual catalog, including its dollar ranges.
// Respect "under 1,000" literally and assign shared endpoints to the next
// band, except for 2,500 which remains in the fourth band.
import { REHAB_BANDS } from './rehab-catalog.js'
export function rehabGuide(sqft, scope) {
  if (!Number.isFinite(sqft) || sqft <= 0 || !['Light','Medium','Heavy'].includes(scope)) return null
  const band = REHAB_BANDS.find(b=>sqft < b.max || (sqft===2500 && b.max===2500))
  const [low,reference] = band[scope.toLowerCase()]
  return {low,reference,openEnded:scope==='Heavy'}
}

// Compare evidence before the age floor, so the floor cannot pick its own band.
// Never use a target offer, the seller's price, or age alone to infer condition.
export function scopeComparison(reads, result) {
  if (reads.homeType !== 'SINGLE_FAMILY' || !(result.rehab > 0) || result.killers?.length ||
      result.turnkey || result.rehabTier !== 'age') return null
  const total = Number(reads.scope?.total)
  if (!(Number(reads.scope?.photos) >= 8) || !Number.isFinite(total) || total <= 0) return null
  for (const scope of ['Heavy','Medium','Light']) {
    const band = rehabGuide(reads.sqft, scope)
    if (!band || total < band.low || (!band.openEnded && total > band.reference)) continue
    return { scope, ...band, total, aboveReference: total > band.reference,
      reserve: Math.round(result.rehab - total) }
  }
  return null
}
