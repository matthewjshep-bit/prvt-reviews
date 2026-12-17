// machine-strip.test.mjs — the strip on Offers and Deals tells the truth
// (2026-12-10 audit R3, R2, UX10-F2, ARC-04).
//
// At 18:40Z on 12-10 GET /machine said { trouble: [] } while Bricked had
// refused every call since about 11-27 (402: subscription), seven
// underwrites an Apify 403 stopped sat unpriced with no retry coming, and
// the buyer pulse had started 30 and drafted none. 930 drafts were held, and
// the only line about them called them replies the nightly check handles.
// Display only: nothing here sends, retries or closes anything.
//
//   node --test machine-strip.test.mjs

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "machine-strip-test-"));
delete process.env.DATABASE_URL;
delete process.env.CARD_SENDS_ENABLED;

const { default: express } = await import("express");
const { store } = await import("./store.js");
const { default: createDashboardRouter } = await import("./routes/dashboard.js");
const { default: createOffersRouter } = await import("./routes/offers.js");
const { recordProviderFailures } = await import("./auto-underwrite.js");
const { recordEvent } = await import("./contact-record.js");
const { holdFlag } = await import("./shared/lane-breaker.js");
const { providerTroubles, PROVIDER_FAILURE_AREA } = await import("./shared/machine-health.js");

let LOC = "loc-strip-0";
const resolveLocation = () => ({ locationId: LOC, client: { call: async () => ({}) } });
const app = express();
app.use(express.json());
app.use("/api/dashboard", createDashboardRouter({ resolveLocation }));
app.use("/api/offers", createOffersRouter({ resolveLocation, uploadDir: process.env.DATA_DIR }));
const server = app.listen(0);
const B = `http://127.0.0.1:${server.address().port}`;
await store.init();
test.after(() => server.close());

const DAY = 86400000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const get = async (p) => { const r = await fetch(`${B}${p}`); const j = await r.json(); assert.equal(r.status, 200, j.error); return j; };
const fresh = () => { LOC = `loc-strip-${crypto.randomUUID().slice(0, 8)}`; return LOC; };
// The strip's own read, past its five-minute memo.
const trouble = async () => (await get("/api/dashboard/machine?fresh=1")).trouble;

test("the machine strip stays empty when nothing is wrong", async () => {
  fresh();
  assert.deepEqual(await trouble(), []);
});

test("Bricked refusing underwrite after underwrite shows on the machine strip, not only on a job a deploy forgets", async () => {
  const loc = fresh();
  // Three runs on 12-09 Pacific, each with Bricked's 402 in its warnings
  // beside the house's own (which never leave the job).
  for (let i = 0; i < 3; i++) {
    const job = { id: `uw-${i}`, warnings: ["comps: 16 in the ring, 16 with a year built", "subject property was stale: 1 Elm St → 2 Oak St", "Bricked.ai: Bricked 402: An active subscription is required."] };
    await recordProviderFailures(job, { store, locationId: loc });
  }
  const lines = await trouble();
  const line = lines.find((l) => /Bricked/.test(l.text));
  assert.ok(line, JSON.stringify(lines));
  assert.equal(line.level, "warn", "a degraded provider is a warning, not a stopper");
  assert.match(line.text, /Bricked refused 3 underwrites since today \(402: An active subscription is required\.\)/);
  assert.doesNotMatch(line.text, /Elm|Oak/, "never the house");
  // The kept record is the provider's words, never the house.
  const errs = await store.listAppErrorsSince(loc, ago(DAY));
  assert.equal(errs.length, 1);
  assert.doesNotMatch(errs[0].message, /Elm|Oak/);
  assert.equal(errs[0].area, "underwrite-provider", "not a stopper area: no daily @Matt");
});

test("Apify refusing underwrites shows on the machine strip, as Bricked and RentCast do", async () => {
  const loc = fresh();
  for (let i = 0; i < 3; i++) {
    await recordProviderFailures({ id: `uw-a${i}`, warnings: [
      "comps search failed (Apify 403): usage limit reached",
      "Bricked.ai: Bricked 402: An active subscription is required.",
      "RentCast 401: invalid api key",
    ] }, { store, locationId: loc });
  }
  const lines = await trouble();
  for (const name of ["Apify \\(Zillow\\)", "Bricked", "RentCast"]) {
    assert.ok(lines.some((l) => new RegExp(`^${name} refused 3 underwrites`).test(l.text)), `${name}: ${JSON.stringify(lines)}`);
  }
  assert.match(lines.find((l) => /^Apify/.test(l.text)).text, /\(403: usage limit reached\)/);
});

test("a provider that said no in words, with no status, still shows on the machine strip", async () => {
  const loc = fresh();
  for (let i = 0; i < 2; i++) await recordProviderFailures({ id: `uw-u${i}`, warnings: ["Bricked unauthorized"] }, { store, locationId: loc });
  const line = (await trouble()).find((l) => /Bricked/.test(l.text));
  assert.ok(line);
  assert.match(line.text, /^Bricked refused 2 underwrites since today: they went on/);
});

test("a provider refusing for two weeks says the date it started, not a weekday that sounds like this week", () => {
  const now = Date.parse("2026-12-10T19:00:00Z");
  const row = { area: PROVIDER_FAILURE_AREA, fingerprint: "f1", message: "Bricked 402: An active subscription is required.", count: 87,
    firstAt: "2026-11-27T20:00:00Z", lastAt: "2026-12-10T18:00:00Z", reopenedAt: null };
  const [line] = providerTroubles([row], { now });
  assert.match(line.text, /^Bricked refused 87 underwrites since Nov 27, 13 days ago \(402/);
  // Within the week the weekday still reads right.
  const [week] = providerTroubles([{ ...row, firstAt: "2026-12-05T20:00:00Z" }], { now });
  assert.match(week.text, /since Sat \(402/);
});

test("a provider fixed and broken again counts from when it broke again, not the old outage", () => {
  const now = Date.parse("2026-12-10T19:00:00Z");
  const row = { area: PROVIDER_FAILURE_AREA, fingerprint: "f1", message: "Bricked 402: An active subscription is required.", count: 89,
    firstAt: "2026-11-27T20:00:00Z", lastAt: "2026-12-10T18:00:00Z", reopenedAt: "2026-12-09T18:00:00Z" };
  const [line] = providerTroubles([row], { now });
  assert.equal(line.since, "2026-12-09T18:00:00Z");
  assert.match(line.text, /^Bricked refused underwrites again since yesterday \(402/);
  assert.doesNotMatch(line.text, /89|Nov 27/, "not the total from both outages");
});

test("one provider refusal is not a line, and a street map timing out is never one", async () => {
  const loc = fresh();
  await recordProviderFailures({ id: "uw-1", warnings: ["Bricked.ai: Bricked 402: An active subscription is required."] }, { store, locationId: loc });
  for (let i = 0; i < 3; i++) await recordProviderFailures({ id: `uw-s${i}`, warnings: ["street map: overpass-api.de: timed out — side of the main roads not checked"] }, { store, locationId: loc });
  assert.deepEqual(await trouble(), []);
});

test("underwrites a provider stopped, that nothing will retry, show on the machine strip", async () => {
  const loc = fresh();
  // The Today timers on, the key check off (production on 12-10).
  const retried = { conversationAi: { enabled: true, driver: { timers: { enabled: true } } } };
  await store.saveOfferSettings(loc, { ...retried, autoPricing: { enabled: true } });
  for (const [i, street] of ["10 Fir St", "12 Fir St"].entries()) {
    await store.createOffer({ id: crypto.randomUUID(), locationId: loc, contactId: `c-${i}`, address: `${street}, Kent, WA 98031`, status: "draft", createdAt: ago(2 * DAY),
      statusHistory: [], autoUnderwrite: { jobId: `uw-${i}`, held: ["stopped early — comps search failed (Apify 403)"] } });
  }
  const line = (await trouble()).find((l) => l.id === "stopped-early");
  assert.ok(line);
  assert.match(line.text, /^2 underwrites stopped early on a provider's error and have no number: the daily key check is off/);
  assert.doesNotMatch(line.text, /Fir St/);
  // Automatic pricing off: they are houses to price, not a machine to fix.
  await store.saveOfferSettings(loc, retried);
  assert.equal((await trouble()).find((l) => l.id === "stopped-early"), undefined);
});

test("a buyer pulse that started thirty and drafted none shows on the machine strip", async () => {
  const loc = fresh();
  const at = ago(3 * 3600000);
  for (let i = 0; i < 30; i++) {
    const claimKey = `pulse_sent:b-${i}:day`;
    await recordEvent({ store, locationId: loc, contactId: `b-${i}`, party: "investor", type: "pulse_sent", at, source: "conversation", dedupeKey: claimKey, data: { trigger: "daily" } });
    await recordEvent({ store, locationId: loc, contactId: `b-${i}`, party: "investor", type: "pulse_voided", at, source: "conversation", dedupeKey: `pulse_voided:${claimKey}`, data: { claimKey, why: "nothing was drafted" } });
  }
  const line = (await trouble()).find((l) => l.id === "empty:buyerPulse");
  assert.ok(line);
  assert.match(line.text, /The buyer pulse started 30 today and drafted none/);
  // One drafted is a pulse doing its job.
  const loc2 = fresh();
  for (let i = 0; i < 30; i++) {
    const claimKey = `pulse_sent:b-${i}:day`;
    await recordEvent({ store, locationId: loc2, contactId: `b-${i}`, party: "investor", type: "pulse_sent", at, source: "conversation", dedupeKey: claimKey, data: {} });
    if (i) await recordEvent({ store, locationId: loc2, contactId: `b-${i}`, party: "investor", type: "pulse_voided", at, source: "conversation", dedupeKey: `pulse_voided:${claimKey}`, data: { claimKey } });
  }
  assert.deepEqual(await trouble(), []);
});

test("a real stopper stays at the top of the strip, above the warnings", async () => {
  const loc = fresh();
  for (let i = 0; i < 2; i++) await recordProviderFailures({ id: `uw-${i}`, warnings: ["Bricked.ai: Bricked 402: An active subscription is required."] }, { store, locationId: loc });
  await store.setJobCursor(loc, "machineTrouble", { at: ago(60000), doc: { at: ago(60000), stoppers: [{ id: "job:outreach", text: "Outreach autopilot hasn't run in 30h." }] } });
  const lines = await trouble();
  assert.deepEqual(lines.map((l) => l.id.split(":")[0]), ["job", "provider"]);
  assert.equal(lines[0].level, undefined);
});

test("the outbox says how many held drafts are replies and how many the machine started, and why they wait", async () => {
  const loc = fresh();
  const mk = (over) => store.createReplyDraft({ locationId: loc, contactId: `c-${crypto.randomUUID().slice(0, 6)}`, status: "draft", reply: "hi", autoSend: { decided: false, reason: "" }, ...over });
  // Two people's replies held for a person.
  for (let i = 0; i < 2; i++) await mk({ humanReason: "a reply the bot couldn't place is a person's call" });
  // Twelve lot owner first texts held for one reason.
  for (let i = 0; i < 12; i++) await mk({ outbound: { kind: "lot_owner_open" }, humanReason: "reads like a machine: a greeting with no name", autoSend: { decided: false, reason: "it waits for you: it reads like a machine" } });
  // Eleven agent nudges the lane breaker holds; six of them held a week ago.
  for (let i = 0; i < 11; i++) {
    const d = await mk({ outbound: { kind: "outreach_nudge" }, autoSend: { decided: false, reason: holdFlag("outreach_nudge", `4 of the last 50 agent nudges got a STOP within 48 hours`) } });
    await store.updateReplyDraft(d.id, { ...d, heldAt: i < 6 ? ago(7 * DAY) : ago(DAY) });
  }
  const r = await get("/api/offers/automations/conversation?counts=1");
  assert.equal(r.drafts, undefined, "the counts alone: no draft rows");
  assert.deepEqual(r.counts, { draft: 25, scheduled: 0 });
  assert.equal(r.held.replies, 2);
  assert.equal(r.held.machine, 23);
  const owners = r.held.groups.find((g) => g.kind === "lot_owner_open");
  assert.deepEqual({ n: owners.n, reason: owners.reason, lane: owners.lane }, { n: 12, reason: "reads like a machine: a greeting with no name", lane: false });
  const nudges = r.held.groups.find((g) => g.kind === "outreach_nudge");
  assert.deepEqual({ n: nudges.n, stale: nudges.stale, lane: nudges.lane, reason: nudges.reason }, { n: 11, stale: 6, lane: true, reason: "the lane breaker stopped follow-ups to new agents" });
  assert.ok(!JSON.stringify(r.held).includes("couldn't place"), "a person's reply is a count, never its words");
  // The full outbox carries the same counts beside its list.
  const full = await get("/api/offers/automations/conversation");
  assert.equal(full.held.machine, 23);
  assert.ok(Array.isArray(full.drafts));
});

test("turning off Bricked clears its cached outage but retains unrelated problems", async () => {
  const loc = fresh();
  for (let i = 0; i < 3; i++) {
    await recordProviderFailures({ id: "disabled-"+i, warnings: ["comps search failed (Apify 403): usage limit reached", "Bricked.ai: Bricked 402: An active subscription is required."] }, { store, locationId:loc });
  }
  assert.ok((await trouble()).some(t=>t.text.startsWith("Bricked ")));
  await store.saveOfferSettings(loc, {brickedOnDrafts:false});
  const r = await get("/api/dashboard/machine");
  assert.ok(r.trouble.some(t=>t.text.startsWith("Apify ")));
  assert.ok(!r.trouble.some(t=>t.text.startsWith("Bricked ")));
});

test("desk preview separates drafts and earliest scheduled messages without sending or exposing thread data",async()=>{
  const loc=fresh();
  const add=(status,sendAt,reply)=>store.createReplyDraft({locationId:loc,contactId:"a",reply,status,sendAt,inbound:"PRIVATE_THREAD",humanReason:"check terms"});
  const first="2027-01-01T15:00:00.000Z";
  await add("scheduled",first,"first");
  for(let i=0;i<22;i++)await add("scheduled","2027-02-01T15:00:00.000Z","later");
  await add("draft",first,"review");
  await add("sent",first,"done");
  const read=q=>get("/api/offers/automations/conversation?preview=1"+q);
  const summary=await read("");
  assert.deepEqual(summary.counts,{draft:1,scheduled:23});
  assert.equal(summary.next,first);
  assert.deepEqual(summary.rows,[]);
  const queue=await read("&show=scheduled");
  assert.equal(queue.rows[0].text,"first");
  assert.equal(queue.rows.length,20);
  assert.ok(!JSON.stringify(queue).includes("PRIVATE_THREAD"));
  const drafts=await read("&show=draft");
  assert.deepEqual(drafts.rows.map(x=>x.text),["review"]);
  assert.equal(drafts.rows[0].reason,"check terms");
  for(let i=0;i<22;i++)await store.createReplyDraft({locationId:loc,contactId:"out"+i,status:"draft",reply:"intro",outbound:{kind:"outreach_open"}});
  const replies=await read("&show=replies");
  assert.deepEqual(replies.rows.map(x=>x.text),["review"]);
  assert.equal(replies.held.replies,1);
  assert.equal(replies.held.machine,22);
});

test("deal signals remain visible behind newer drafts without exposing the agent's text",async()=>{
  const locationId=fresh();
  await store.createReplyDraft({locationId,contactId:"a",party:"agent",status:"draft",intent:"counter",inbound:"PRIVATE_COUNTER"});
  for(let i=0;i<21;i++) await store.createReplyDraft({locationId,contactId:"other"+i,party:"investor",intent:"counter",status:"draft"});
  const r=await get("/api/offers/automations/conversation?preview=1&show=replies");
  assert.equal(r.rows.length,22);
  assert.deepEqual(r.rows.filter(x=>x.signal).map(x=>x.signal),["counter"]);
  assert.ok(!JSON.stringify(r).includes("PRIVATE_COUNTER"));
});

test("an old acceptance draft with tentative wording cannot show an agreed price in preview",async()=>{
  const locationId=fresh();
  await store.createReplyDraft({locationId,contactId:"a",status:"draft",party:"agent",intent:"acceptance",
    inbound:"They would consider your offer",reply:"Agreed!",humanReason:"They accepted"});
  for(const show of ["draft","replies"]){
    const r=await get("/api/offers/automations/conversation?preview=1&show="+show);
    assert.equal(r.rows[0].signal,"conditional");
    assert.equal(r.rows[0].text,"");
    assert.match(r.rows[0].reason,/No agreement confirmed/);
  }
});

test("queue pages reach older drafts and scheduled messages with tied timestamps",async()=>{
  const locationId=fresh();
  for(const status of ["draft","scheduled"]){
    for(let i=0;i<23;i++) await store.createReplyDraft({locationId,contactId:"c"+i,status,reply:"r"+i,sendAt:"2027-02-01T14:00:00Z"});
    const page=offset=>get("/api/offers/automations/conversation?preview=1&show="+status+"&offset="+offset);
    const first=await page(0),last=await page(20);
    assert.equal(first.more,true);
    assert.equal(last.more,false);
    assert.equal(last.rows.length,3);
    assert.equal(new Set([...first.rows,...last.rows].map(x=>x.id)).size,23);
    assert.equal(last.next,first.next);
  }
});

test("the two queues isolate a shared contact and reset archives only unsent owner outreach",async()=>{
  const locationId=fresh();
  const make=patch=>store.createReplyDraft({locationId,contactId:"both",status:"draft",...patch});
  const outbound={kind:"lot_owner_open"};
  const docs=await Promise.all([{outbound},{outbound:{kind:"lot_owner_follow"}},
    {outbound:{kind:"outreach_open"}},{lane:"owner",inbound:"a reply"},{lane:"builder"},
    {outbound,status:"scheduled",sendAt:"2028-01-01T12:00:00Z"},{outbound,status:"sent"},
    {outbound,locationId:"elsewhere"},{outbound,inbound:"protect this"}].map(make));
  const base="/api/offers/automations/conversation";
  const view=lane=>get(base+"?preview=1&show=draft&lane="+lane);
  const reset=()=>fetch(B+base+"/archive-owner-drafts",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({ids:docs.map(d=>d.id)})});
  assert.equal((await reset()).status,409);
  await store.saveOfferSettings(locationId,{lotFinder:{focus:"builders"}});
  assert.deepEqual((await view("agents")).counts,{draft:1,scheduled:0});
  assert.equal((await view("agents")).next,null);
  const luxury=await view("luxury");
  assert.deepEqual(luxury.counts,{draft:5,scheduled:1});
  assert.equal(luxury.held.replies,2);
  assert.equal((await (await reset()).json()).archived,2);
  assert.equal((await (await reset()).json()).archived,0);
  assert.equal((await view("luxury")).rows.length,3);
  for(const d of docs.slice(2))assert.equal((await store.getReplyDraft(d.id)).status,d.status);
});

test("older owner replies identified by routing source stay out of agent queues",async()=>{
  const locationId=fresh();
  await store.createReplyDraft({locationId,contactId:"a",party:"agent",partySource:"lot_owner",status:"draft",inbound:"hello"});
  const url="/api/offers/automations/conversation?preview=1&show=replies&lane=";
  const owner=await get(url+"luxury");
  assert.equal(owner.held.replies,1);
  assert.equal(owner.rows.length,1);
  assert.equal((await get(url+"agents")).counts.draft,0);
});
