import {parseUsAddress,sameHouse} from "./shared/us-address.js";
import {houseKey} from "./shared/current-offer.js";
import {newBuild} from "./renovated-sales.js";

const day=86400000;
// Only two distinct recorded sales, preserving losses. The first is the
// acquisition. The second needs renovation evidence specific to that sale.
export function resaleSample(c,sales=[],now=Date.now()) {
  const sold=Date.parse(c.saleDate);
  if (!c.address || c.status!=="SOLD" || c.homeType!=="SINGLE_FAMILY" || !c.verifiedRemodel ||
      c.remodel!=="renovated" || !c.yearBuilt || newBuild(c,now) || !(sold<=now && c.price>0) ||
      !Array.isArray(sales) || sales[0]?.date!==c.saleDate || sales[0]?.price!==c.price) return null;
  const buy=Date.parse(sales[1]?.date);
  if (!(sales[1]?.price>0 && sold-buy>=30*day && sold-buy<=548*day))return null;
  return {address:c.address,buy, sold,price:c.price};
}

export function resaleScore(records,now=Date.now()){
  const houses=new Map(records.map(r=>[r.houseKey,r.doc]));
  const matched=new Map();
  for(const r of records) for(const x of r.doc?.resaleSamples||[]){
    const key=houseKey(x.address), d=houses.get(key);
    if (!d || !(x.sold<=now && x.price>0) || !sameHouse(d.address,x.address))continue;
    const a=parseUsAddress(d.address),b=parseUsAddress(x.address);
    if (!a.city||!b.city||!a.state||a.state!==b.state||a.unit||b.unit||(a.zip&&b.zip&&a.zip!==b.zip)) continue;
    const pred=(d.history||[]).filter(h=>h.arv>0 && Date.parse(h.at)<x.buy && x.buy-Date.parse(h.at)<=180*day)
      .sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))[0];
    if (pred && (!matched.has(key)||x.sold<matched.get(key).sold))
      matched.set(key,{sold:x.sold,error:pred.arv/x.price-1});
  }
  const errors=[...matched.values()].map(x=>x.error);
  const abs=errors.map(Math.abs).sort((a,b)=>a-b),n=abs.length;
  return {n,over10:errors.filter(e=>e>0.10000001).length,
    medianErrorPct:n?Math.round(50*(abs[Math.floor((n-1)/2)]+abs[Math.floor(n/2)])):null};
}
