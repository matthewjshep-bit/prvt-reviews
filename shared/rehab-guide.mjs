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
