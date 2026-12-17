import { answeredByLetter } from "./shared/letter-status.js";
import { rehabGuide } from "./shared/rehab-guide.js";

// A second check using sales we have already paid for. Never changes a grade.
export function secondRead({v, nearby=[], used=[], sqft, comparison, now=Date.now()}) {
  if (v?.grade!=="B" || !(v.arv>0 && sqft>0)) return null;
  const street=c=>String(c.address||"").split(",")[0].toLowerCase().replace(/[^a-z0-9]/g,"");
  const seen=new Set(used.map(street)), ids=new Set(used.map(c=>c.id).filter(Boolean)), values=[];
  for(const c of nearby) {
    const key=street(c), age=now-Date.parse(c.saleDate);
    if(!key || seen.has(key) || (c.id && ids.has(c.id)) || c.remodel!=="renovated" ||
       c.distance==null || !(c.distance>=0 && c.distance<=1 && age>=0 && age<=365*86400000) ||
       !(c.price>0 && Math.abs(c.sqft/sqft-1)<=0.2)) continue;
    seen.add(key);
    if(c.id) ids.add(c.id);
    values.push(c.price*sqft/c.sqft);
    if(values.length===5)break;
  }
  values.sort((a,b)=>a-b);
  const n=values.length;
  const median=n>=3?Math.round((values[Math.floor(n/2)]+values[Math.floor((n-1)/2)])/2):null;
  const band=rehabGuide(sqft,comparison?.scope);
  return { n, median, gap:median?Math.round(100*(median/v.arv-1)):null,
    ...(band?{band:{...band,scope:comparison.scope,belowFloor:v.rehab<band.low}}:{}) };
}

export async function recoverSearch({error,key,subject,address,pull}) {
  // The RentCast token must never be sent to a different provider.
  if(!key?.trim() || ![401,403,429,500,502,503,504].includes(error?.providerStatus)) throw error;
  const backup=await pull({apiKey:key,address,months:12,widen:false});
  const s=backup?.subject;
  if(!s || !backup.comps?.length || ![subject.lat,subject.lng,s.lat,s.lng].every(Number.isFinite) ||
     Math.hypot(subject.lat-s.lat,subject.lng-s.lng)>0.001 ||
     (subject.sqft>0 && s.sqft>0 && Math.abs(subject.sqft/s.sqft-1)>0.1)) throw error;
  return {...backup,subject};
}

export async function closeLetterRequest(store,offer) {
  if (!store.updateReplyDraftIf || !offer.sends?.at(-1)?.letter?.image) return;
  const rows=await store.listReplyDrafts(offer.locationId,{contactId:offer.contactId,limit:10});
  const latest=rows.find(d=>d.inbound && !d.outbound);
  if (!answeredByLetter(latest,offer) || Date.parse(latest.createdAt)>=Date.parse(offer.sends.at(-1).ts)) return;
  await store.updateReplyDraftIf(latest.id,"draft",{...latest,status:"handled",answeredBy:"offer_letter",
    answeredOfferId:offer.id,updatedAt:new Date().toISOString()});
}
