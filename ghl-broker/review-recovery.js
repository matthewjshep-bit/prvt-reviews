// Catch up missing agent drafts. This path never publishes a price or an offer.
import {threadPassed} from "./shared/flip-read.js";
import {parseUsAddress,sameHouse,oneAgentsHouse} from "./shared/us-address.js";
import {retryEligible,houseSettled,retryableNow} from "./shared/underwrite-retry.js";
import {pricedByHand} from "./shared/underwrite-model.js";
import {KEY_HEALTH_CURSOR} from "./shared/machine-health.js";
import {holdFor} from "./bot-hold.js";
import {optedOutFor} from "./opt-out.js";
import {getContact} from "./ghl.js";
import {recordEvent} from "./contact-record.js";

export function untouched(o) {
  return o?.status==="draft" && o.autoUnderwrite && !o.autoUnderwrite.reviewOnly &&
    !o.deal && !o.filedWith && !o.supersededBy && !o.approved && !o.pin && !o.asset?.lane &&
    !pricedByHand(o) && !o.cashAmount && !o.sends?.length && !o.floatSentAt &&
    !o.draft?.cashPreview && !Number(o.draft?.inputs?.arv) && !o.draft?.comps?.selected?.length &&
    !o.draft?.comps?.manual?.length && !o.draft?.comps?.captured?.length;
}

export function recoveryPlan({rows=[],offers,now,keyHealth,max,operator=false}) {
  const out=[];
  const matches=(a,b)=>sameHouse(a.address,b.address) ||
    (a.contactId===b.contactId && oneAgentsHouse(a.address,b.address));
  const add=p=>{
    const a=parseUsAddress(p.address);
    if(out.length>=max || !a.houseNo || !a.city || !["WA","OR"].includes(a.state) || a.unit ||
        out.some(x=>matches(x,p)) || offers.some(o=>o.id!==p.replaceOfferId && o.address && matches(o,p))) return;
    out.push(p);
  };
  const failed=offers.filter(o=>o.id&&o.contactId&&o.address&&untouched(o)&&retryEligible(o,{now})&&!houseSettled(o,offers));
  const retry=o=>{
    const f=retryEligible(o,{now});
    // Operator catch-up after an independently verified successful Zillow run.
    if (!retryableNow(f,keyHealth,{failedAt:o.autoUnderwrite.finishedAt||o.createdAt}) &&
        !(operator && f.auth && f.provider==="apify")) return;
    add({address:o.address,contactId:o.contactId,replaceOfferId:o.id,source:"failed"});
  };
  const tierIds=new Set(rows.map(r=>r.offer?.id).filter(Boolean));
  for(const r of rows){
    if(!r.ok || !r.contactId || !r.house?.address || r.openCards>1 || r.chasing || r.saidYes)continue;
    if(r.offer){
      const o=failed.find(o=>o.id===r.offer.id && o.contactId===r.contactId && sameHouse(o.address,r.house.address));
      if(o)retry(o);
    } else add({contactId:r.contactId,address:r.house.address,source:"tier1"});
  }
  for(const o of failed) if(!tierIds.has(o.id))retry(o);
  return out;
}

export async function planReviews({store,locationId,rows,max,now,operator}) {
  const offers=await store.listOffers(locationId,{limit:5000,lean:true});
  const keyHealth=(await store.getJobCursor(locationId,KEY_HEALTH_CURSOR))?.doc||{};
  return recoveryPlan({offers,rows,max,now,keyHealth,operator});
}

export async function startReview({item,client,store,locationId,start,day}) {
  const {address,contactId,replaceOfferId}=item;
  // Mirror the underwriter's own pass check before it consumes a daily slot.
  const drafts = await store.listReplyDrafts(locationId, {contactId,status:["draft","scheduled","sent"],limit:30});
  if (threadPassed({address,drafts})) return {skipped:"Already passed or waiting on the agent"};
  const contact=await getContact(client,contactId);
  if(contact?.id!==contactId || (await holdFor({store,locationId,contactId,offerId:replaceOfferId})).held ||
     await optedOutFor({store,locationId,contactId,contact,strict:true}))return {skipped:"Contact paused or unavailable"};
  const prior=replaceOfferId ? await store.getOffer(replaceOfferId) : null;
  if(replaceOfferId && (!untouched(prior)||prior.contactId!==contactId||prior.locationId!==locationId||
      prior.address!==address||!retryEligible(prior)))return {skipped:"Draft changed"};
  const claim=await recordEvent({store,locationId,contactId,address,party:"agent",type:"audit_action",
    source:"tier_one",offerId:replaceOfferId||null,data:{kind:"review_missing"},
    dedupeKey:replaceOfferId ? "audit:timer_uw_retry:offer:"+replaceOfferId : "review:"+day+":"+address.toLowerCase()});
  if(!claim.inserted)return {skipped:"Already checked"};
  return start({address,contactId,message:"",replaceOfferId,reviewOnly:true,prior});
}
