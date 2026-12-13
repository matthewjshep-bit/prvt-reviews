// One exact-address property record only when the original listing lacks
// core facts. Never use a neighbor, an AVM, or an alternative listing price.
import { parseUsAddress, sameStreet } from "./shared/us-address.js";
import { milesBetween } from "./shared/comp-match.js";

const positive = n => Number.isFinite(n) && n > 0;
const fields = ["sqft","beds","baths","yearBuilt"];
const cache = new Map();
const norm = s => String(s || "").trim().toLowerCase().replace(/[ .-]/g,"");
export async function recoverSubject({address, facts, resolved, key, request = fetch, now = Date.now()}) {
  if (!key?.trim() || (facts?.homeType && facts.homeType !== "SINGLE_FAMILY") ||
      (facts?.homeType && fields.every(k=>positive(facts[k])))) return null;
  const a = parseUsAddress(address);
  if (!a.houseNo || !a.city || !a.state || a.unit) return null;
  const query = new URLSearchParams({address,limit:"2"});
  const cached = cache.get(address);
  let r;
  if (cached && now >= cached.at && now-cached.at < 86400000) r=cached.row;
  else {
    const response = await request("https://api.rentcast.io/v1/properties?"+query,{
      headers:{"X-Api-Key":key,Accept:"application/json"},signal:AbortSignal.timeout(12000),redirect:"error"});
    if (!response.ok) throw Error("RentCast property lookup "+response.status);
    const rows=await response.json();
    if (!Array.isArray(rows) || rows.length!==1) return null;
    const x=rows[0];
    if (!x || !x.addressLine1 || x.addressLine2 || x.propertyType!=="Single Family" || !sameStreet(address,x.addressLine1) ||
        parseUsAddress(x.addressLine1).unit || norm(a.city)!==norm(x.city) || norm(a.state)!==norm(x.state) ||
        (a.zip && a.zip!==String(x.zipCode))) return null;
    r={point:{lat:x.latitude,lng:x.longitude},sqft:x.squareFootage,beds:x.bedrooms,baths:x.bathrooms,
      yearBuilt:x.yearBuilt,lotSqft:x.lotSize,homeType:"SINGLE_FAMILY"};
    if (![r.point.lat,r.point.lng].every(n=>Number.isFinite(n)&&n!==0) ||
        !fields.every(k=>positive(r[k])) || r.yearBuilt<1800 || r.yearBuilt>new Date(now).getUTCFullYear()) return null;
    if (cache.size>=300) cache.clear();
    cache.set(address,{row:r,at:now});
  }
  for (const p of [facts?.point, resolved?.precision==="address"?resolved:null]) {
    if(p && (milesBetween(p,r.point) ?? Infinity)>0.1) return {hold:"Address conflict: RentCast and the mapped property are over 0.1 mile apart"};
  }
  if ((facts?.sqft && Math.abs(facts.sqft/r.sqft-1)>0.1) ||
      (facts?.yearBuilt && Math.abs(facts.yearBuilt-r.yearBuilt)>3) ||
      ["beds","baths"].some(k=>facts?.[k] && Math.abs(facts[k]-r[k])>1))
    return {hold:"Property facts conflict between Zillow and RentCast"};
  const merged={...facts,homeType:r.homeType};
  for(const k of [...fields,"lotSqft"]) if(!positive(merged[k]) && positive(r[k])) merged[k]=r[k];
  return {facts:merged,point:r.point,hold:"Verify property facts recovered from RentCast before offering"};
}
