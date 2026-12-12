import test from 'node:test';
import assert from 'node:assert/strict';
import { engineSendGate, gradeBPlan, engineOnDraft } from './auto-underwrite.js';
import { scopeComparison } from './shared/rehab-guide.js';
import { draftActivityRow } from './store.js';
const v={grade:"B",arv:800000,rehab:115000,rehabTier:"age",open:415000,walkAway:430000,triage:"long_shot"};
test("discounted openings cannot override a valuation issue under strict review",()=>{
  for (const misses of [undefined,[],["arv"],["kind"],["zip"],["rehab","arv"],["rehab"]]) {
    const engine={v2:{...v,misses}};
    const hold=engineSendGate({engine,liveB:"live",requireVerifiedValue:true});
    assert.equal(!hold,misses?.length===1 && misses[0]==="rehab");
    const plan=gradeBPlan({engine,saved:{pricingV2:{liveB:"shadow",requireVerifiedValue:true}}});
    assert.equal(plan.wouldSend,!hold);
    assert.equal(engineSendGate({engine,liveB:"live"}),"");
  }
});
test("the repair comparison never lowers a price reserve or invents missing evidence",()=>{
  const reads={homeType:"SINGLE_FAMILY",sqft:1600,scope:{total:80000,photos:8}};
  const guide=scopeComparison(reads,v);
  assert.equal(guide.scope,"Medium");
  assert.equal(guide.reserve,35000);
  assert.equal(engineOnDraft({repairs:115000},{...v,scopeComparison:guide}).engine.rehab,115000);
  for(const diff of [{sqft:0},{homeType:"LOT"},{scope:{total:80000,photos:7}}]) assert.equal(scopeComparison({...reads,...diff},v),null);
  assert.equal(scopeComparison(reads,{...v,rehabTier:"gut"}),null);
});
test("offer history uses only the needed provider metadata",()=>{
  const row=draftActivityRow({jobId:"j",outbound:{step:3},delivery:{status:"delivered",phone:"private"}});
  assert.deepEqual(row,{jobId:"j",outbound:{step:3},delivery:{status:"delivered"}});
});

import { readsFrom } from './price-v2.js';
import { priceHouse } from './shared/price-engine.js';
test("a higher ARV from another property or an unspecified house never supplies evidence",()=>{
  const address="106 Main St, Kent, WA 98030";
  const events=[{type:"agent_estimate",address,data:{arv:600000,rehab:70000},at:"2026-12-01"},
    {type:"agent_estimate",address:"36 Cedar Rd, Kent, WA 98030",data:{arv:990000},at:"2026-12-02"},
    {type:"agent_estimate",address:"106 Main St, Seattle, WA 98101",data:{arv:950000},at:"2026-12-04"},
    {type:"agent_estimate",address:"106 Main St #2, Kent, WA 98030",data:{arv:920000},at:"2026-12-05"},
    {type:"agent_estimate",data:{arv:980000,rehab:220000},at:"2026-12-03"}];
  const r=readsFrom({address,events,facts:{countyCondition:23}});
  assert.equal(r.theirArv,600000);
  assert.equal(r.theirRepairs,70000);
  assert.equal(r.countyCondition,null);
  const base={...r,homeType:"SINGLE_FAMILY",sqft:1400,yearBuilt:1970,list:510000};
  const price=arv=>priceHouse({...base,comps:{n:5,arv}});
  assert.ok(!price(660000).valueConflict);
  const high=price(660001);
  assert.ok(high.valueConflict);
  assert.match(engineSendGate({engine:{v2:high},liveB:"live"}),/verify/);
});
