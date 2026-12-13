import test from "node:test";
import assert from "node:assert/strict";
import {secondRead,recoverSearch,closeLetterRequest} from "./offer-evidence.js";
import {answeredByLetter,letterStatus} from "./shared/letter-status.js";
import {voiceFlags, hardVoiceKeys} from "./shared/voice.js";
import {searchRows} from "./comps-zillow.js";
const d={id:"d",locationId:"l",contactId:"c",propertyAddress:"123 Maple St, Seattle",party:"agent",channel:"sms",inbound:"Can you send me the LOI?",createdAt:"2026-12-10T15:00Z",status:"draft"};
const send={ts:"2026-12-11T16:00Z",results:{sms:{ok:true},email:{ok:false,error:"invalid"}},docs:["image"],letter:{image:true,direct:true,link:"sms"}};
const o={id:"o",locationId:"l",contactId:"c",address:d.propertyAddress,sends:[send]};
test("only a fulfilled standalone request for that address is reconciled",async()=>{
  assert.ok(answeredByLetter(d,o));
  for(const changes of [{outbound:{}},{contactId:"x"},{propertyAddress:"123 Maple St"},{inbound:"Send the LOI and call me"},{createdAt:"2026-12-12T16:00Z"},{heldAt:"today"},{humanReason:"price"}])assert.ok(!answeredByLetter({...d,...changes},o));
  assert.ok(!answeredByLetter(d,{...o,sends:[{...send,results:{sms:{ok:false}}}]}));
  const writes=[];
  await closeLetterRequest({listReplyDrafts:async()=>[d],updateReplyDraftIf:async(...a)=>writes.push(a)},o);
  assert.equal(writes[0][1],"draft");
  assert.equal(writes[0][2].status,"handled");
});
test("reports only confirmed channel results and never invents old links",()=>{
  assert.equal(letterStatus(o).label,"Auto · MMS sent · Email failed · Page via MMS");
  assert.ok(letterStatus(o).attention);
  assert.equal(letterStatus({...o,sends:[{...send,letter:null}]}).label,"Text sent · Email failed");
  assert.equal(letterStatus({...o,autoSendPending:{at:"2026-12-12"}}).label,"Letter pending");
});
test("grade B compares distinct, recent, similarly sized additional sales",()=>{
  const sale={sqft:1400,price:400000,distance:0.7,saleDate:"2026-09-10",remodel:"renovated"};
  const nearby=["1","2","3","4","4"].map(n=>({...sale,address:n+" Main"}));
  const opts={now:Date.parse("2026-12-10"),nearby,used:[nearby[0]],sqft:1400,v:{grade:"B",rehab:45000,arv:500000},comparison:{scope:"Medium"}};
  const r=secondRead(opts);
  assert.deepEqual([r.n,r.median,r.gap,r.band.low,r.band.belowFloor],[3,400000,-20,50000,true]);
  assert.equal(secondRead({...opts,used:nearby.slice(0,2)}).median,null);
  assert.equal(secondRead({...opts,v:{grade:"A"}}),null);
});
test("hold private details and repeated asks without blocking a first question",()=>{
  const flags=(text,prior=[],kind="offer_nudge")=>hardVoiceKeys(voiceFlags({text,prior,kind}));
  assert.ok(flags("Did his ex girlfriend leave?").includes("private relationship detail"));
  assert.ok(flags("Still tracking permits.",["Working on permits","Checking the permit"]).includes("repeated permit update"));
  assert.ok(flags("What's the full address?",["Full address?","Exact address?"],"address_chase").includes("repeated address request"));
  assert.ok(!flags("What's the full address?",[],"address_chase").includes("repeated address request"));
});
test("backup requires dedicated credentials, bounded search and a matching house",async()=>{
  const error=Object.assign(new Error("failed"),{providerStatus:403});
  const subject={lat:47,lng:-122,sqft:1200};
  const pull=async args=>{assert.equal(args.widen,false);return {subject,comps:[{}]}};
  const opts={error,key:"dedicated",subject,address:"123 Main",pull};
  assert.equal((await recoverSearch(opts)).comps.length,1);
  await assert.rejects(recoverSearch({...opts,key:""}),error);
  await assert.rejects(recoverSearch({...opts,subject:{...subject,lat:48}}),error);
});
test("one rate-limit retry and no retry for access denial",async t=>{
  let calls=0;
  t.mock.method(globalThis,"fetch",async()=>++calls===1?new Response("",{status:429,headers:{"retry-after":"0"}}):calls===2?Response.json([{ok:true}]):new Response("",{status:403}));
  assert.equal((await searchRows("rate",1,"test","sold")).length,1);
  await assert.rejects(searchRows("denied",1,"test","sold"),{providerStatus:403});
  assert.equal(calls,3);
});
