import test from "node:test";
import assert from "node:assert/strict";
import { queueRead, recordOperations, readOperations, sweepState } from "./operations.js";
import { claimDailyRun, closeDailyRun } from "./daily-gate.js";
import { pendingBatch } from "./routes/offers.js";
import { saleRange, evidenceGap } from "./renovated-sales.js";
import { buildSystemPrompt } from "./conversation-prompt.js";

const start = Date.parse("2026-12-01T21:00:00Z");
test("seven Pacific days, one missed queue poll, one late draft and a stopped broker", async()=>{
  const rows = new Map();
  const store = {
    getJobCursor: async (loc,k)=>rows.get(loc+k),
    setJobCursor: async (loc,k,v)=>rows.set(loc+k,v),
    countReplyDrafts:async()=>3, countPendingLetters:async()=>2, heldDraftGroups:async()=>[{machine:false,n:1}],
    listReplyDrafts:async()=>[],
  };
  for (let i=0;i<8;i++){
    const now=start+i*86400000;
    rows.set("afollowUp",{doc:{lastDaily:new Date(now).toISOString(),last:{status:"done",started:5}}});
    if (i!==5) queueRead("a",now);
    store.listReplyDrafts=async()=>i===4?[{contactName:"private"}]:[];
    await recordOperations({store,locationId:"a",now,expected:true,hour:16,failed:[],live:true});
    const r=await readOperations(store,"a",now);
    assert.equal(r.queueStale,i===5);
    assert.equal(r.late,i===4?1:0);
    assert.equal(r.pending,2);
    assert.equal(r.history.at(-1).started,5);
  }
  const r=await readOperations(store,"a",start+7*86400000+3600000);
  assert.equal(r.history.length,7);
  assert.equal(r.stale,true);
  assert.equal(JSON.stringify(r).includes("private"),false);
  assert.equal(await readOperations(store,"b"),null);
  assert.equal(sweepState({},start,true,16),"missing");
  assert.equal(sweepState({},start,false,16),"off");
});
test("late follow-up recovery allows only one broker and fails closed on a cursor outage",async()=>{
  let row=null;
  const store={getJobCursor:async()=>row,compareJobCursor:async(l,k,prior,next)=>{
    if(row!==prior)return false;
    row=next;return true;
  }};
  const args={store,locationId:"l",cursorName:"followUp",now:start,hourNow:21,startHour:16,windowHours:7,strict:true};
  const pair=await Promise.all([claimDailyRun(args),claimDailyRun(args)]);
  assert.equal(pair.filter(x=>x.go).length,1);
  await closeDailyRun({...args,claimedAt:"older"});
  assert.ok(row.doc.run);
  await closeDailyRun({...args,claimedAt:row.at,last:{status:"done"}});
  assert.equal((await claimDailyRun(args)).go,false);
  store.getJobCursor=async()=>{throw Error("offline")};
  await assert.rejects(claimDailyRun(args),/offline/);
});
test("held letters do not crowd out the next batch",()=>{
  const all=Array.from({length:25},(_,i)=>i);
  assert.deepEqual([0,1,2].flatMap(i=>pendingBatch(all,10,900000*i)),all);
});
test("thin or dispersed sales are never shown as tight support",()=>{
  const sales=[400000,500000,650000].map(price=>({price,sqft:1500}));
  assert.equal(saleRange({sqft:1500},sales.slice(1)),null);
  assert.deepEqual(saleRange({sqft:1500},sales),{low:400000,median:500000,high:650000,wide:true});
});
test("agent SMS negotiation instructions stay out of owner and buyer conversations",()=>{
  assert.match(buildSystemPrompt({}),/A counter is information/);
  for (const opts of [{lane:"owner"},{party:"investor"},{channel:"email"}])
    assert.doesNotMatch(buildSystemPrompt(opts),/A counter is information/);
});

test("an unavailable road map and an unverified remodel explain the hold independently",()=>{
  const s={homeType:"SINGLE_FAMILY",yearBuilt:1960,beds:3,baths:2,sqft:1600};
  assert.equal(evidenceGap(s,[s,s,s],[]),"road map unavailable · renovation unconfirmed");
});
