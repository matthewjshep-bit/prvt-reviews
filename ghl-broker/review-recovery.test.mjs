import assert from "node:assert/strict";
import test from "node:test";
import {recoveryPlan,untouched} from "./review-recovery.js";
import {recoverSubject} from "./subject-recovery.js";
import {verifyBorderline} from "./renovated-sales.js";
import {resaleScore,resaleSample} from "./resale-check.js";
import {houseKey} from "./shared/current-offer.js";

const address="12 Arbor St, Kent, WA 98031",now=Date.parse("2026-12-12"),day=86400000;
test("only distinct active Tier 1 houses or failed, unpriced drafts can be recovered",()=>{
  const o={id:"f",status:"draft",createdAt:new Date(now-day).toISOString(),address,contactId:"a",
    autoUnderwrite:{held:["stopped early — Zillow comps lookup failed (Apify 403)"]}};
  const rows=[{ok:true,contactId:"x",house:{address:"23 Main St, Kent, WA"},openCards:1}];
  const plan=(offers,more={})=>recoveryPlan({rows,offers,max:10,now,operator:true,...more});
  assert.equal(plan([o]).length,2);
  assert.equal(plan([o],{operator:false}).length,1);
  assert.equal(plan([o],{max:1}).length,1);
  assert.equal(plan([o,{...o,id:"o",status:"sent",sends:[{}]}]).length,1);
  assert.equal(plan([o],{rows:[{...rows[0],chasing:true}]}).length,1);
  assert.equal(plan([{...o,autoUnderwrite:{...o.autoUnderwrite,retriedAt:"yesterday"}}]).length,1);
  for(const patch of [{pin:{}},{deal:{}},{sends:[{}]},{cashAmount:1},{approved:{}},{asset:{lane:"luxury"}},{draft:{inputs:{arv:20000}}}])
    assert.ok(!untouched({...o,...patch}));
});
test("missing facts are recovered only from one matching property, preserving existing reliable facts",async()=>{
  const record={addressLine1:"12 Arbor St",city:"Kent",state:"WA",zipCode:"98031",propertyType:"Single Family",
    latitude:47.38,longitude:-122.22,bedrooms:3,bathrooms:2,squareFootage:1800,yearBuilt:1950};
  let count=0;
  const run=(rows,facts={},resolved)=>recoverSubject({address,key:"test",facts,now,resolved,request:async url=>{
    assert.equal(new URL(url).host,"api.rentcast.io");count++;
    return {ok:true,json:async()=>rows};
  }});
  assert.equal(await run([record,record]),null);
  for(const patch of [{city:"Seattle"},{zipCode:"98004"},{addressLine1:"13 Arbor St"},{addressLine2:"Unit A"},{propertyType:"Land"}])
    assert.equal(await run([{...record,...patch}]),null);
  const r=await run([record],{baths:1.75});
  assert.equal(r.facts.baths,1.75);
  assert.equal(r.facts.sqft,1800);
  const calls=count;
  assert.equal((await run([],{sqft:3100})).facts,undefined);
  assert.equal((await run([],{}, {precision:"address",lat:48,lng:-122})).facts,undefined);
  assert.equal(await run([],r.facts),null);
  assert.equal(count,calls);
});
test("photo review requires high confidence and actual photo downloads and runs only to close a gap",async()=>{
  const subject={sqft:1800,yearBuilt:1970,beds:3,baths:2,homeType:"SINGLE_FAMILY"};
  const pool=[1,2,3].map(id=>({...subject,id,address:id+" Elm St",price:510000,status:"SOLD",distance:.25,
    saleDate:"2026-10-10",remodel:"renovated",verifiedRemodel:id<3,side:{across:[]}}));
  const media=new Map([[3,{photos:[1,2,3,4]}]]);
  let calls=0;
  const run=imagesRead=>verifyBorderline({subject,pool,address,media,now,grade:async batch=>{
    assert.equal(batch.length,1);calls++;return {grades:[{id:"3",imagesRead,condition:"renovated",confidence:"high"}]};
  }});
  assert.deepEqual(await run(3),[]);
  assert.deepEqual(await run(5),[3]);
  pool[2].verifiedRemodel=true;
  assert.deepEqual(await run(6),[]);
  pool.pop();assert.deepEqual(await run(6),[]);
  assert.equal(calls,2);
});
test("resale scoring needs a later acquisition and separate renovated exit, deduplicates and preserves losses",()=>{
  const c={address,status:"SOLD",homeType:"SINGLE_FAMILY",yearBuilt:1987,saleDate:"2026-11-01",price:500000,verifiedRemodel:true,remodel:"renovated"};
  const sales=[{date:c.saleDate,price:c.price},{date:"2026-02-01",price:525000}];
  const x=resaleSample(c,sales,now);
  assert.equal(resaleSample(c,sales.slice(0,1),now),null);
  assert.equal(resaleSample({...c,yearBuilt:2025},sales,now),null);
  const pred={houseKey:houseKey(address),doc:{address,history:[{arv:575000,at:"2026-01-20"},{arv:500000,at:"2026-10-20"}]}};
  const samples={houseKey:"other",doc:{resaleSamples:[x,x]}};
  assert.deepEqual(resaleScore([pred,samples],now),{n:1,medianErrorPct:15,over10:1});
  pred.doc.history.shift();
  assert.equal(resaleScore([pred,samples],now).n,0);
});
