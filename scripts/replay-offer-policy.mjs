// No external services. Replay only the price arithmetic and repair floors.
// Historical inputs are not contemporaneous price predictions or realized returns.
import { readFileSync } from "node:fs";
import { priceHouse } from "../shared/price-engine.js";
import { flipMargin } from "../shared/flip-margin.js";
const { deals } = JSON.parse(readFileSync(new URL("../shared/fixtures/price-golden.json", import.meta.url)));
for (const [maoPct,targetFee] of [[70,30000],[75,15000]]) {
  const rows = [];
  for (const d of deals) {
    const inputs = d.outcome === "won" ? d.matt : d.outcome === "dead" ? d.buyers : null;
    if (!inputs?.arv || !inputs?.rehab || !(d.contract > 0)) continue;
    const { open, walkAway, rehab } = priceHouse({ sqft:d.sqft, yearBuilt:d.yearBuilt, homeType:d.homeType,
      comps:{arv:inputs.arv,n:4},theirRepairs:inputs.rehab }, { maoPct,targetFee,minFee:15000 });
    rows.push({id:d.id,contract:d.contract,open,walkAway,rehab,paid:d.buyerPaid||null,
      vsPaid:d.buyerPaid ? open+targetFee-d.buyerPaid : null,
      downside:flipMargin({arv:inputs.arv,rehab,offer:open,fee:targetFee})?.downside});
  }
  console.log({maoPct,targetFee});
  console.table(rows);
}
