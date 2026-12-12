// Offline sensitivity analysis. No condition labels are inferred from prices.
import { readFileSync } from 'node:fs'
import { rehabGuide } from '../shared/rehab-guide.mjs'
import { rehabFloor } from '../shared/rehab-floor.js'
const {deals}=JSON.parse(readFileSync(new URL('../shared/fixtures/price-golden.json',import.meta.url)))
const sample=deals.filter(d=>d.sqft>0 && d.matt.rehab>0 && (!d.homeType || d.homeType==='SINGLE_FAMILY'))
const rows=sample.map(d=>{
  const floor=rehabFloor({sqft:d.sqft,yearBuilt:d.yearBuilt}).floor
  const heavy=rehabGuide(d.sqft,'Heavy').reference
  return {floor,heavy,matt:d.matt.rehab,buyer:d.buyers?.rehab,known:!!d.homeType}
})
const buyers=rows.filter(r=>r.buyer>0)
console.log({total:deals.length,included:rows.length,confirmedType:rows.filter(r=>r.known).length,
  aboveMatt:rows.filter(r=>r.floor>r.matt).length,aboveHeavy:rows.filter(r=>r.matt>r.heavy).length,
  buyers:buyers.length,buyersAboveReference:buyers.filter(r=>r.buyer>r.heavy).length,
  buyersAboveMatt:buyers.filter(r=>r.buyer>r.matt).length,
  buyerExcess:buyers.map(r=>r.buyer-r.heavy).sort((a,b)=>a-b)})
