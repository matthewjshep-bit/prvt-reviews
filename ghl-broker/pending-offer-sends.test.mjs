// pending-offer-sends.test.mjs — the tick's send retries read only what's
// waiting, and a few names come without the whole investor book.
//
// 2026-11-09: retryPendingOfferSends and sendPaperAfterSilence each read the
// newest 300 whole offer documents (about 9KB each) every fifteen minutes to
// find the handful waiting on a send, and Flow read the 3.5MB investor book on
// every thirty-second poll for a few names. On the JSON store, through the
// real router; the SQL twins are checked as text here and run for real in
// store-pg.test.mjs when CI gives it a Postgres.
//
//   node --test pending-offer-sends.test.mjs

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "pending-offer-sends-test-"));
process.env.CARD_SENDS_ENABLED = "true";
delete process.env.DATABASE_URL;

const { store, pendingSendsQuery, contactNamesQuery } = await import("./store.js");
const { default: createOffersRouter } = await import("./routes/offers.js");

const LOC = "loc-pending-sends";
const client = { call: async () => ({}) };
const router = createOffersRouter({ resolveLocation: () => ({ locationId: LOC, client }), uploadDir: process.env.DATA_DIR, publicBaseUrl: "http://127.0.0.1:1" });
await store.init();
await store.saveOfferSettings(LOC, { conversationAi: { enabled: true } });

// Tuesday 2026-10-06, 11am Pacific: inside the auto-send hours.
const NOW = Date.parse("2026-10-06T18:00:00Z");
const DAY = 86400000;
const iso = (t) => new Date(t).toISOString();
let k = 0;
const mk = (over = {}) => store.createOffer({
  id: crypto.randomUUID(), locationId: LOC, contactId: `agent-${++k}`, contactName: "Robin Invented",
  address: `${100 + k} Larkspur Ln, Kent, WA 98031`, cashAmount: 250000, status: "new", statusHistory: [], ...over,
});

test("the pending-send retry reads only offers waiting to send", async () => {
  for (let i = 0; i < 12; i++) await mk();
  const stale = await mk({ autoSendPending: { reason: "after hours", at: iso(NOW - 10 * DAY), by: "audit" } });
  await mk({ autoSendPending: { reason: "after hours", at: iso(NOW - DAY), by: "audit" }, deal: { stage: "under_contract" } });

  const calls = [];
  const real = store.listOffers;
  store.listOffers = async (...a) => { calls.push(a[1] || {}); return real.apply(store, a); };
  try {
    const r = await router.retryPendingOfferSends({ client, locationId: LOC, now: NOW });
    assert.equal(r.checked, 1, "one offer is waiting; the deal and the other twelve are never read");
    assert.equal(calls.length, 0, "no read of the book");
  } finally { store.listOffers = real; }
  assert.equal((await store.getOffer(stale.id)).autoSendPending, undefined, "a week-old pending send is still dropped");
});

test("a float with no paper yet waits to send; one with paper tried, an old float or a deal doesn't", async () => {
  const since = iso(NOW - 15 * DAY);
  const fresh = await mk({ proactive: { realmCheckAt: iso(NOW - 3 * DAY) } });
  await mk({ proactive: { realmCheckAt: iso(NOW - 3 * DAY) }, paperAfterFloat: { status: "sent" } });
  await mk({ proactive: { realmCheckAt: iso(NOW - 40 * DAY) } });
  await new Promise((r) => setTimeout(r, 5)); // the newest row, by a clear margin
  await mk({ proactive: { realmCheckAt: iso(NOW - 3 * DAY) }, deal: { stage: "under_contract" } });
  const rows = await store.listPendingOfferSends(LOC, { floatedSince: since });
  assert.ok(rows.some((o) => o.id === fresh.id));
  assert.equal(rows.filter((o) => o.proactive?.realmCheckAt).length, 1);
  assert.ok((await store.listPendingOfferSends(LOC)).every((o) => o.autoSendPending), "without floatedSince, only held sends");
  assert.equal((await store.listPendingOfferSends(LOC, { floatedSince: since, limit: 1 })).length, 0, "only among the newest");
});

test("a few names come from the investor book, then the contact record, without reading the book", async () => {
  await store.upsertInvestors(LOC, [{ contactId: "buyer-1", name: "Quinn Buyer", doc: { name: "Quinn Buyer" } }]);
  await store.upsertContactProfile(LOC, "buyer-1", { name: "Q. Buyer" });
  await store.upsertContactProfile(LOC, "agent-x", { name: "Sky Agent" });
  const real = store.listInvestors;
  store.listInvestors = async () => { throw new Error("the whole book was read"); };
  try {
    assert.deepEqual(await store.contactNamesByIds(LOC, ["buyer-1", "agent-x", "nobody", "", null, "buyer-1"]), { "buyer-1": "Quinn Buyer", "agent-x": "Sky Agent" });
    assert.deepEqual(await store.contactNamesByIds(LOC, []), {});
    assert.deepEqual(await store.contactNamesByIds("another-loc", ["buyer-1"]), {}, "one location's names only");
  } finally { store.listInvestors = real; }
});

test("the Postgres twins narrow in SQL, among the newest rows, and never a deal", () => {
  const q = pendingSendsQuery({ locationId: "L", limit: 300, floatedSince: "2026-10-01T00:00:00.000Z" });
  assert.match(q.text, /where id in \(select id from offers where location_id = \$1 order by created_at desc limit \$2\)/);
  assert.match(q.text, /jsonb_typeof\(doc->'autoSendPending'\) = 'object'/);
  assert.match(q.text, /doc #>> '\{proactive,realmCheckAt\}' >= \$3/);
  assert.match(q.text, /coalesce\(doc->'deal', 'null'::jsonb\) in/);
  assert.deepEqual(q.params, ["L", 300, "2026-10-01T00:00:00.000Z"]);
  assert.doesNotMatch(pendingSendsQuery({ locationId: "L" }).text, /realmCheckAt/);
  const n = contactNamesQuery({ locationId: "L", ids: ["a", "b"] });
  assert.match(n.text, /from investors[\s\S]*union all[\s\S]*from contact_profiles[\s\S]*order by pri/);
  assert.deepEqual(n.params, ["L", ["a", "b"]]);
});

test("an obsolete pending offer cannot send another property to the same agent", async () => {
  const contactId = "two-homes";
  const old = await mk({ contactId, address: "19 Elm St, Kent, WA", createdAt: iso(NOW - 2*DAY),
    autoSendPending: { by: "audit", at: iso(NOW-DAY) } });
  // The queued house closes between the timer scan and the GHL lookup.
  const scan = store.listPendingOfferSends;
  store.listPendingOfferSends = async (...args) => {
    const rows = await scan.apply(store,args);
    await store.updateOffer(old.id, {...old,status:"passed"});
    return rows;
  };
  await mk({ contactId, address: "25 Pine St, Kent, WA", imageUrl: "https://example.org/b.jpg" });
  await store.createReplyDraft({ locationId: LOC, contactId, status: "sent", inbound: "Thanks", channel: "sms" });
  const testClient = { call: async (p) => p.startsWith("/contacts/") ? {contact:{id:contactId,phone:"+12065550100"}} : {} };
  try { await router.retryPendingOfferSends({ client:testClient, locationId:LOC, now:NOW }); }
  finally { store.listPendingOfferSends = scan; }
  assert.match((await store.getOffer(old.id)).autoSendGaveUp?.reason || "", /current open offer/);
});

test("rejected email routes the page to MMS and records only the accepted channel", async () => {
  const contactId = "fallback";
  const offer = await mk({contactId, imageUrl:"https://example.org/a.jpg", pdfUrl:"https://example.org/a.pdf"});
  const attempts = [];
  const testClient = {call: async (p, opts) => {
    if (p.startsWith("/contacts/")) return {contact:{id:contactId,phone:"+12065550101",email:"test@example.org"}};
    if (p === "/conversations/messages") {
      attempts.push(opts.body);
      if(opts.body.type === "Email") throw Error("invalid email");
      return {messageId:"accepted"};
    }
    return {};
  }};
  const deps = router.conversationDepsFor({locationId:LOC,client:testClient,saved:{}});
  const request = {contactId,offerId:offer.id,transcript:"Thanks",unattended:true,channels:["sms","email"],docs:["image","pdf"]};
  const r = await deps.sendOfferDocs(request);
  assert.equal(r.ok,true,r.reason);
  assert.deepEqual(r.channels,["sms"]);
  assert.ok(attempts[0].attachments.includes(offer.pdfUrl));
  assert.deepEqual(attempts[1].attachments,[offer.imageUrl]);
  assert.match(attempts[1].message,/\/o\//);
  assert.doesNotMatch(attempts[1].message,/in your email/);
  const events = await store.listContactEvents(LOC,contactId,{limit:10});
  assert.deepEqual(events.find(e=>e.type==="offer_sent").data.channels,["sms"]);
  await deps.sendOfferDocs(request);
  assert.equal(attempts.filter(a=>a.type==="SMS").length,1);
});

test("new qualified Grade A letters use only the PDF, image and matching page", async () => {
  const { directLetter } = await import("./direct-letter.js");
  const contactId = "agent-direct";
  const so = {onClearUnderwrite:true,directGradeAFrom:iso(NOW-DAY)};
  const saved = {autoPricing:{enabled:true},conversationAi:{enabled:true,parties:{agent:{sendOffer:so}}}};
  await store.saveOfferSettings(LOC,saved);
  const pricing = {live:true,grade:"A",triage:"workable",moves:0,arv:500000,rehab:70000,investorPrice:280000,
    open:250000,walkAway:265000,listPrice:310000,sellerNumber:300000};
  const o = await mk({contactId,pricing,autoUnderwrite:{startedAt:iso(NOW),basis:"engine",passed:true,grade:"A"},
    calc:{offers:{cash:{amount:250000}}},imageUrl:"https://example.org/a.jpg",pdfUrl:"https://example.org/a.pdf",
    psaPdfUrl:"https://example.org/never.pdf"});
  assert.ok(directLetter(o,so));
  assert.ok(!directLetter(o,{...so,directGradeAFrom:iso(NOW+1)}));
  for(const patch of [{grade:"B"},{triage:"long_shot"},{listPrice:270000},{sellerNumber:240000},{arv:450000},{moves:1}])
    assert.ok(!directLetter({...o,pricing:{...pricing,...patch}},so));
  for(const patch of [{cashAmount:240000},{asset:{lane:"luxury"}},{pdfUrl:null},{sends:[{}]}])
    assert.ok(!directLetter({...o,...patch},so));
  const messages = [];
  let dnd = true;
  const agent = {call:async (p,opts) => {
    if(p.startsWith("/contacts/")) return {contact:{id:contactId,dnd,phone:"+12065550102",email:"agent@example.org"}};
    if(p==="/conversations/messages") messages.push(opts.body);
    return {};
  }};
  const deps = router.conversationDepsFor({locationId:LOC,client:agent,saved});
  const req = {contactId,offerId:o.id,transcript:"Thanks",by:"grade_a",unattended:true};
  await store.createReplyDraft({locationId:LOC,contactId,status:"sent",inbound:"Thanks",party:"agent",channel:"sms"});
  assert.equal((await deps.sendOfferDocs(req)).ok,false);
  assert.equal(messages.length,0);
  dnd=false;
  const r=await deps.sendOfferDocs(req);
  assert.ok(r.ok,r.reason);
  assert.deepEqual(messages.map(m=>m.type),["Email","SMS"]);
  assert.deepEqual(messages[0].attachments,[o.pdfUrl,o.imageUrl]);
  assert.match(messages[0].html,/\/o\//);
  assert.deepEqual(messages[1].attachments,[o.imageUrl]);
  await deps.sendOfferDocs(req);
  assert.equal(messages.length,2);
});

test("75% offer uses the same fee, seller cap and list cap on creation and retry", async () => {
  const { directLetter } = await import("./direct-letter.js");
  const { priceHouse } = await import("./shared/price-engine.js");
  const { flipMargin } = await import("./shared/flip-margin.js");
  const pricingV2 = {maoPct:75,targetFee:15000,minFee:15000};
  const so = {onClearUnderwrite:true,directGradeAFrom:iso(NOW-DAY)};
  const reads = {comps:{arv:800000,n:5},scope:{total:90000,photos:12},homeType:"SINGLE_FAMILY",list:575000};
  const v = priceHouse(reads,pricingV2);
  assert.equal(v.open,495000);
  assert.equal(v.walkAway,v.open);
  const o = {id:"o",status:"new",contactId:"c",address:"1 Main",pdfUrl:"pdf",imageUrl:"img",
    autoUnderwrite:{basis:"engine",grade:"A",startedAt:iso(NOW),passed:true},
    pricing:{...v,live:true,moves:0,listPrice:reads.list},cashAmount:v.open,calc:{offers:{cash:{amount:v.open}}}};
  assert.ok(!directLetter(o,so,{pricingV2}));
  const subjectInfo={sqft:1600,homeType:"SINGLE_FAMILY",beds:3,baths:2,yearBuilt:1975};
  const comps=[1,2,3,4].map(id=>({...subjectInfo,id,address:id+" A St",status:"SOLD",price:v.arv,
    distance:0.2,saleDate:iso(Date.now()-DAY),remodel:"renovated",verifiedRemodel:true,side:{across:[]}}));
  o.snapshot={subjectInfo,comps:{selected:[1,2,3,4],result:{loadedFor:o.address,comps}}};
  assert.ok(directLetter(o,so,{pricingV2}));
  for (const patch of [{reviewOnly:true},{factCheck:"needs review"}])
    assert.ok(!directLetter({...o,autoUnderwrite:{...o.autoUnderwrite,...patch}},so,{pricingV2}));
  comps[0].verifiedRemodel=false;
  assert.ok(!directLetter(o,so,{pricingV2}));
  comps[0].verifiedRemodel=true;
  assert.ok(!directLetter(o,so,{}));
  assert.ok(!directLetter(o,so,{pricingV2,holdMonths:48}));
  assert.ok(!directLetter(o,so,{pricingV2:{...pricingV2,maoPct:80}}));
  assert.equal(priceHouse({...reads,list:549900},pricingV2).open,494750);
  assert.equal(priceHouse({...reads,sellerNumber:480100},pricingV2).open,480000);
  const margin = flipMargin({arv:800000,rehab:90000,offer:495000,fee:15000},
    {holdingModel:"flat",holdMonths:5,holdMonthlyCost:1000,buyClosingPct:1,sellingCostPct:7});
  assert.deepEqual(margin,{purchase:510000,base:133900,downside:83200});
});

test("new Grade B agent letters require comparable completed renovations, including on retry", async () => {
  const { directLetter } = await import("./direct-letter.js");
  const { mergeFacts,streetKey } = await import("./comps-zillow.js");
  const { nearbyComps } = await import("./auto-underwrite.js");
  const contactId = "agent-b-direct", address="1218 Avery St, Kent, WA";
  const so = {onClearUnderwrite:true,directGradeAFrom:iso(NOW-DAY),directGradeBFrom:iso(NOW-DAY)};
  const saved = {autoPricing:{enabled:true},pricingV2:{liveA:true,liveB:"live",maoPct:75,minFee:15000,targetFee:15000,gradeBOpenPct:10},
    conversationAi:{enabled:true,parties:{agent:{sendOffer:so}}}};
  await store.saveOfferSettings(LOC,saved);
  const subjectInfo={homeType:"SINGLE_FAMILY",sqft:1600,beds:3,baths:2,yearBuilt:1975};
  const rows=[1,2,3].map(id=>({...subjectInfo,id,address:id+" Apple St",saleDate:iso(Date.now()-DAY*95).slice(0,10),
    status:"SOLD",price:780000+id*10000,distance:id/10,side:{across:[]}}));
  const enrich=description=>mergeFacts(rows,new Map(rows.map(c=>[streetKey(c.address),{description}])));
  const comps=enrich("Fully renovated home with a fenced yard.");
  const snapshot={subjectInfo,comps:{selected:[1,2,3],result:{loadedFor:address,comps}}};
  const pricing={live:true,grade:"B",triage:"workable",moves:0,arv:800000,rehab:90000,investorPrice:510000,
    open:445500,engineOpen:495000,lowerOpenPct:10,walkAway:495000,listPrice:575000,sellerNumber:0,misses:["rehab"]};
  const o=await mk({address,contactId,pricing,snapshot,cashAmount:pricing.open,
    autoUnderwrite:{startedAt:iso(NOW),basis:"engine",passed:true,grade:"B"},
    calc:{offers:{cash:{amount:pricing.open}}},imageUrl:"https://example.org/b.jpg",pdfUrl:"https://example.org/b.pdf"});
  assert.ok(directLetter(o,so,saved));
  assert.ok(!directLetter(o,{...so,directGradeBFrom:iso(NOW+1)},saved));
  assert.ok(!directLetter(o,so,{...saved,pricingV2:{...saved.pricingV2,liveB:"shadow"}}));
  for(const patch of [{misses:["zip"]},{triage:"no_fit"},{lowerOpenPct:0},{sellerNumber:440000},{engineOpen:500000}])
    assert.ok(!directLetter({...o,pricing:{...pricing,...patch}},so,saved));
  for(const patch of [{yearBuilt:new Date().getUTCFullYear()},{isNewConstruction:true},{address:rows[1].address},
    {status:"FOR_SALE"},{side:null},{side:{across:[{}]}},{distance:1.05},{beds:5},{baths:4},{sqft:2000},
    {yearBuilt:null},{saleDate:iso(Date.now()-366*DAY)},{price:1200000},{verifiedRemodel:false}]) {
    const changed=structuredClone(o);
    Object.assign(changed.snapshot.comps.result.comps[0],patch);
    assert.ok(!directLetter(changed,so,saved),JSON.stringify(patch));
  }
  for(const text of ["Like new with new paint and new carpet", "Potential for a fully renovated home"])
    assert.ok(!enrich(text)[0].verifiedRemodel);
  assert.equal(nearbyComps({compsData:{comps:enrich("New construction, fully renovated home.")},subjectFacts:subjectInfo,eraGivesWay:true}).length,0);
  const messages=[];
  const agent={call:async(p,opts)=>{
    if(p.startsWith("/contacts/"))return {contact:{id:contactId,phone:"+12065550102",email:"agent@example.org"}};
    if(p==="/conversations/messages")messages.push(opts.body);
    return {};
  }};
  const deps=router.conversationDepsFor({locationId:LOC,client:agent,saved});
  const req={contactId,offerId:o.id,transcript:"Thanks",by:"grade_b",unattended:true};
  await store.createReplyDraft({locationId:LOC,contactId,status:"sent",inbound:"Thanks",party:"agent",channel:"sms"});
  assert.equal((await deps.sendOfferDocs({...req,by:"grade_a"})).ok,false);
  const result=await deps.sendOfferDocs(req);
  assert.ok(result.ok,result.reason);
  await deps.sendOfferDocs(req);
  assert.deepEqual(messages.map(m=>m.type),["Email","SMS"]);
  assert.deepEqual(messages[0].attachments,[o.pdfUrl,o.imageUrl]);
  assert.deepEqual(messages[1].attachments,[o.imageUrl]);
  assert.match(messages[0].html,/\/o\//);
  assert.match(messages[1].message,/\/o\//);
});
