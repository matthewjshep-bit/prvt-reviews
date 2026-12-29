// store-pg.test.mjs — the database prod actually runs.
//
// Every other suite runs the JSON-file store. Prod runs Postgres, and the
// RUNBOOK's hardening notes record a prod-only bug of exactly this class:
// every lean offer row lost its ARV on Postgres while the tests stayed green.
// CI (.github/workflows/test.yml) gives this file a postgres:16 and a
// DATABASE_URL; without one, only the checks that need no database run.
//
//   DATABASE_URL=postgres://… node --test store-pg.test.mjs

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PG = Boolean(process.env.DATABASE_URL);
const skip = PG ? false : "needs DATABASE_URL (CI runs it on a postgres:16)";

// Statements, without the comments, one per semicolon.
const schema = fs.readFileSync(path.join(DIR, "schema.pg.sql"), "utf8");
const statements = schema.replace(/--[^\n]*/g, "").split(";").map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);

test("the schema still applies twice: every statement is a no-op the second time", () => {
  for (const s of statements) {
    if (/^create (unique )?(table|index)\b/i.test(s)) assert.match(s, /^create (unique )?(table|index) if not exists /i, s.slice(0, 80));
    if (/\badd column\b/i.test(s)) assert.match(s, /\badd column if not exists\b/i, s.slice(0, 80));
    if (/\bdrop (table|column|index|constraint)\b/i.test(s)) assert.match(s, /\bdrop (table|column|index|constraint) if exists\b/i, s.slice(0, 80));
  }
  assert.ok(statements.some((s) => /^create index if not exists contact_events_loc_type_at_idx on contact_events \(location_id, type, at desc\)$/i.test(s)),
    "typed event reads have their index");
});

test("the schema still applies twice on a fresh Postgres", { skip }, async () => {
  const { migrate, query } = await import("./db.js");
  // migrate() answers { ok, error } since the boot started recording a failed
  // schema under db:migrate (fix/a-restart-or-deploy-drops-nothing-and-is-announced).
  const first = await migrate();
  assert.equal(first.ok, true, `first apply: ${first.error}`);
  const second = await migrate();
  assert.equal(second.ok, true, `second apply: ${second.error}`);
  const { rows } = await query(`select indexname from pg_indexes where tablename = 'contact_events' and indexname = 'contact_events_loc_type_at_idx'`);
  assert.equal(rows.length, 1);
});

// The rest runs only against Postgres.
const LOC = `loc-pg-${crypto.randomUUID().slice(0, 8)}`;
let store = null;
async function pg() {
  if (!store) {
    ({ store } = await import("./store.js"));
    await store.init();
  }
  return store;
}

test("a lean offer row keeps its ARV on Postgres", { skip }, async () => {
  const s = await pg();
  const id = crypto.randomUUID();
  await s.createOffer({
    id, locationId: LOC, contactId: "agent-lean", address: "77 Juniper Ct, Auburn, WA 98002", cashAmount: 310000,
    calc: { inputs: { arv: 525000, repairs: 60000, askingPrice: 499000 }, settings: { holdMonths: 5, aiApiKey: "never-on-a-row" }, offers: { cash: { amount: 310000, mode: "flip", wholesaleFee: 15000 } } },
    snapshot: { subjectInfo: { homeType: "SINGLE_FAMILY", lotSqft: 6100 } },
  });
  const row = (await s.listOffers(LOC, { limit: 50, lean: true })).find((o) => o.id === id);
  assert.ok(row, "the lean read finds it");
  assert.equal(row.arv, 525000);
  assert.equal(row.repairs, 60000);
  assert.doesNotMatch(JSON.stringify(row), /never-on-a-row|wholesaleFee/, "the trim is an allowlist");
});

// Lessons → "Houses we lost" (shared/lost-by.js) reads these two off lean rows.
test("a lean offer row keeps what the house sold for and the engine's walk-away on Postgres, and only those", { skip }, async () => {
  const s = await pg();
  const id = crypto.randomUUID();
  await s.createOffer({
    id, locationId: LOC, contactId: "agent-lost", address: "Lost house on Postgres", cashAmount: 280000, status: "passed",
    priceWatch: { listPrice: 349000, status: "SOLD", sold: { price: 318000, at: "2026-10-20" } },
    pricing: { live: true, grade: "A", walkAway: 300000, investorPrice: 410000 },
  });
  const plain = crypto.randomUUID();
  await s.createOffer({ id: plain, locationId: LOC, contactId: "agent-lost", address: "Plain house on Postgres", cashAmount: 250000, status: "sent" });
  const rows = await s.listOffers(LOC, { limit: 50, lean: true });
  const row = rows.find((o) => o.id === id);
  assert.deepEqual(row.soldAfter, { price: 318000, at: "2026-10-20" });
  assert.equal(row.engineWalkAway, 300000);
  assert.equal(row.priceWatch, undefined);
  assert.equal(row.pricing, undefined);
  assert.doesNotMatch(JSON.stringify(row), /410000|349000/);
  const other = rows.find((o) => o.id === plain);
  assert.ok(!("soldAfter" in other) && !("engineWalkAway" in other));
});

test("the pending-send read finds what's waiting, on Postgres, and nothing else", { skip }, async () => {
  const s = await pg();
  const now = Date.now();
  const iso = (d) => new Date(now - d * 86400000).toISOString();
  const mk = (over) => s.createOffer({ id: crypto.randomUUID(), locationId: LOC, contactId: `agent-${crypto.randomUUID().slice(0, 6)}`, address: "5 Sorrel Way, Kent, WA 98031", cashAmount: 200000, ...over });
  const held = await mk({ autoSendPending: { reason: "after hours", at: iso(1), by: "underwrite" } });
  const floated = await mk({ proactive: { realmCheckAt: iso(2) } });
  await mk({ proactive: { realmCheckAt: iso(2) }, paperAfterFloat: { status: "sent" } });
  await mk({ proactive: { realmCheckAt: iso(40) } });
  await mk({ autoSendPending: { reason: "after hours", at: iso(1) }, deal: { stage: "under_contract" } });
  await mk({});
  const held1 = await s.listPendingOfferSends(LOC);
  assert.deepEqual(held1.map((o) => o.id), [held.id]);
  assert.equal(held1[0].autoSendPending.reason, "after hours", "the whole document comes back");
  const both = await s.listPendingOfferSends(LOC, { floatedSince: iso(15) });
  assert.deepEqual(new Set(both.map((o) => o.id)), new Set([held.id, floated.id]));
});

test("a few names come back by id on Postgres, the investor book first", { skip }, async () => {
  const s = await pg();
  await s.upsertInvestors(LOC, [{ contactId: "buyer-pg", name: "Rowan Buyer", doc: { name: "Rowan Buyer" } }]);
  await s.upsertContactProfile(LOC, "buyer-pg", { name: "R. Buyer" });
  await s.upsertContactProfile(LOC, "agent-pg", { name: "Ellis Agent" });
  assert.deepEqual(await s.contactNamesByIds(LOC, ["buyer-pg", "agent-pg", "nobody"]), { "buyer-pg": "Rowan Buyer", "agent-pg": "Ellis Agent" });
});

test("a typed event read on Postgres keeps the newest and only the types asked for", { skip }, async () => {
  const s = await pg();
  const at = (m) => new Date(Date.now() - m * 60000).toISOString();
  await s.appendContactEvents(LOC, "agent-ev", [
    { type: "drive_stopped", at: at(30), source: "operator" },
    { type: "text_summary", at: at(20), source: "conversation" },
    { type: "drive_resumed", at: at(10), source: "operator" },
  ]);
  const rows = await s.listContactEventsSince(LOC, "1970-01-01T00:00:00.000Z", { types: ["drive_stopped", "drive_resumed"], limit: 1 });
  assert.deepEqual(rows.map((e) => e.type), ["drive_resumed"]);
  assert.equal(rows.truncated, true);
});

// Audit 2026-12-05: Autopilot's held-replies count stopped at the list's 50.
// It counts every draft in LOC, so it runs before the party read below adds three.
test("the held-reply count on Postgres counts every row, past the list's limit", { skip }, async () => {
  const s = await pg();
  const mk = (status, contactId) => s.createReplyDraft({ locationId: LOC, contactId, status, reply: "made-up words" });
  for (let i = 0; i < 4; i++) await mk("draft", `held-${i}`);
  await mk("scheduled", "held-0");
  await mk("sent", "held-1");
  assert.equal((await s.listReplyDrafts(LOC, { status: "draft", limit: 2 })).length, 2);
  assert.equal(await s.countReplyDrafts(LOC, { status: "draft" }), 4);
  assert.equal(await s.countReplyDrafts(LOC, { status: ["draft", "scheduled"] }), 5);
  assert.equal(await s.countReplyDrafts(LOC, { status: "draft", contactId: "held-0" }), 1);
});

// 2026-12-12: the corrections shown to later drafts (reviewed-lessons.js; its
// own test has the file store's twin).
test("the corrected drafts read on Postgres finds edits and notes, and nothing the bot sent by itself", { skip }, async () => {
  const s = await pg();
  const loc = `${LOC}-reviewed`;
  const mk = (o) => s.createReplyDraft({ locationId: loc, contactId: "a-1", status: "sent", edited: false, reply: "made-up words", ...o });
  const edited = await mk({ edited: true });
  const noted = await mk({ status: "dismissed", feedback: { code: "too_long", note: "" } });
  await mk({}); await mk({ feedback: null }); await mk({ status: "draft", edited: true });
  assert.deepEqual((await s.listReviewedDrafts(loc, { since: new Date(Date.now() - 86400000).toISOString() })).map((d) => d.id).sort(), [edited.id, noted.id].sort());
  assert.equal((await s.listReviewedDrafts(loc, { limit: 1 })).length, 1);
  assert.equal((await s.listReviewedDrafts(loc, { since: new Date(Date.now() + 86400000).toISOString() })).length, 0);
});

// 2026-12-05: Deals reads buyers' held replies on their own (held-buyer-replies.test.mjs
// has the file store's twin); a blast the machine couldn't schedule is not one.
test("the drafts read on Postgres narrows to one party, and to answers to something they wrote", { skip }, async () => {
  const s = await pg();
  const base = { locationId: LOC, status: "draft", channel: "sms", reply: "", intent: "question", flags: [], actions: [] };
  const held = await s.createReplyDraft({ ...base, contactId: "buyer-held", party: "investor", inbound: "Would you take 380?", intent: "price_pushback" });
  const blast = await s.createReplyDraft({ ...base, contactId: "buyer-blast", party: "investor", inbound: "", intent: "blast_open", outbound: { kind: "blast_open", offerId: "o1" } });
  await s.createReplyDraft({ ...base, contactId: "agent-open", party: "agent", inbound: "Still interested?" });
  const buyers = await s.listReplyDrafts(LOC, { status: "draft", party: "investor", limit: 5 });
  assert.deepEqual(new Set(buyers.map((d) => d.id)), new Set([held.id, blast.id]));
  const answers = await s.listReplyDrafts(LOC, { status: "draft", party: "investor", answersOnly: true, limit: 5 });
  assert.deepEqual(answers.map((d) => d.id), [held.id]);
});

// 2026-12-10 audit UX10-F2: the held drafts added up on Postgres (machine-strip.test.mjs
// has the file store's twin): a person's reply is a count with no words; the machine's
// texts group by kind and reason, with how many were held before `staleBefore`.
test("the held drafts on Postgres add up by who started them and why they wait", { skip }, async () => {
  const s = await pg();
  const loc = `${LOC}-held`;
  const old = new Date(Date.now() - 7 * 86400000).toISOString();
  await s.createReplyDraft({ locationId: loc, contactId: "a-1", status: "draft", humanReason: "made-up reason of theirs" });
  for (let i = 0; i < 3; i++) await s.createReplyDraft({ locationId: loc, contactId: `o-${i}`, status: "draft", outbound: { kind: "lot_owner_open" }, humanReason: "reads like a machine: a greeting with no name", autoSend: { reason: "it waits for you" }, ...(i ? {} : { heldAt: old }) });
  await s.createReplyDraft({ locationId: loc, contactId: "o-9", status: "scheduled", outbound: { kind: "lot_owner_open" } });
  const rows = await s.heldDraftGroups(loc, { staleBefore: new Date(Date.now() - 4 * 86400000).toISOString() });
  const mine = rows.find((r) => !r.machine);
  assert.deepEqual(mine, { kind: null, machine: false, humanReason: "", autoReason: "", n: 1, stale: 0 });
  const owners = rows.find((r) => r.machine);
  assert.deepEqual(owners, { kind: "lot_owner_open", machine: true, humanReason: "reads like a machine: a greeting with no name", autoReason: "it waits for you", n: 3, stale: 1 });
});

test("concurrent pricing workers share a location's daily budget", { skip }, async () => {
  const s = await pg();
  const reserve = day => s.reserveDailyCredit(LOC, "budget-test", { cap: 2, day, at: day+"T12:00:00Z" });
  const results = await Promise.all(Array.from({length:10},()=>reserve("2026-12-12")));
  assert.equal(results.filter(Boolean).length,2);
  assert.equal(await reserve("2026-12-13"),true);
  assert.equal(await reserve("2026-12-12"),false);
  assert.equal((await s.getJobCursor(LOC,"budget-test")).doc.used,1);
});

test.after(async () => {
  if (!PG) return;
  const { pool } = await import("./db.js");
  await pool?.end().catch(() => {});
});

test("Postgres owner draft archive never crosses lanes or statuses", {skip},async()=>{
  const s=await pg(), locationId=crypto.randomUUID();
  const add=patch=>s.createReplyDraft({locationId,contactId:"both",status:"draft",...patch});
  const outbound={kind:"lot_owner_follow"};
  const rows=await Promise.all([{outbound},{outbound,status:"scheduled"},{lane:"owner",inbound:"hello"},{}].map(add));
  assert.equal(await s.countReplyDrafts(locationId,{messageLane:"agents",status:"draft"}),1);
  assert.equal((await s.heldDraftGroups(locationId,{messageLane:"luxury"})).length,2);
  assert.equal(await s.archiveOwnerDrafts(locationId,rows.map(x=>x.id)),1);
  assert.equal((await s.listReplyDrafts(locationId,{messageLane:"luxury",status:"draft",offset:0}))[0].id,rows[2].id);
});

test("older owner messages keep their lane and builder refreshes preserve the contact source",{skip},async()=>{
  const s=await pg(),locationId=crypto.randomUUID();
  await s.createReplyDraft({locationId,contactId:"a",party:"agent",partySource:"lot_owner",status:"draft"});
  assert.equal(await s.countReplyDrafts(locationId,{messageLane:"luxury",status:"draft"}),1);
  const row={builderKey:"a",pocketId:"p"};
  await s.upsertLotBuilders(locationId,[{...row,doc:{reach:"builder"}}]);
  await s.upsertLotBuilders(locationId,[{...row,doc:{reach:"none",exitPrice:3000000}}]);
  const [b]=await s.listLotBuilders(locationId);
  assert.equal(b.doc.reach,"builder");
  assert.equal(b.doc.exitPrice,3000000);
});

test("Postgres keeps a Luxury stage per side and never wipes a saved name with an empty one",{skip},async()=>{
  const s=await pg(),locationId=crypto.randomUUID();
  await s.setLuxuryTracker(locationId,{side:"seller",key:"c1",stage:"talk",note:"",label:{name:"Pat Owner",street:"3 Cedar Ct"}});
  await s.setLuxuryTracker(locationId,{side:"seller",key:"c1",stage:"interested",note:"spring",label:{name:"",street:""}});
  await s.setLuxuryTracker(locationId,{side:"builder",key:"c1",stage:"sent"});
  const [e]=await s.listLuxuryTracker(locationId,"seller");
  assert.deepEqual([e.stage,e.note,e.label.name,e.label.street],["interested","spring","Pat Owner","3 Cedar Ct"]);
  assert.equal(typeof e.updatedAt,"string");
  assert.equal((await s.listLuxuryTracker(locationId)).length,2);
});

test("visual comp jobs on Postgres: one live job a house, comps sent at once all land, claimed once", { skip }, async () => {
  const s = await pg();
  const job = { locationId: LOC, address: "9 Visual Way, Sultan, WA 98294", addressKey: `visual-${LOC}`, contactId: "agent-v", doc: { lat: 47.8, lng: -121.7, comps: [] } };
  const made = await Promise.all([s.createVisualJob(job), s.createVisualJob(job)]);
  assert.deepEqual(made.map((m) => m.created).sort(), [false, true]);
  const { id } = made[0].job;
  assert.equal(made[1].job.id, id);
  assert.equal(await s.addVisualComp(id, { address: "early" }, 3), null, "not running yet");
  assert.equal((await s.moveVisualJob(id, ["queued"], "running")).status, "running");
  const counts = await Promise.all([1, 2, 3, 4].map((x) => s.addVisualComp(id, { address: `${x} A St`, note: "it's \"quoted\"" }, 3)));
  assert.deepEqual(counts.filter(Boolean).sort(), [1, 2, 3]);
  assert.equal(await s.moveVisualJob(id, ["queued"], "failed"), null, "only from the state named");
  assert.equal((await s.listVisualJobs(LOC, { active: true, addressKey: job.addressKey })).length, 1);
  const done = await s.moveVisualJob(id, ["running"], "done", { mapViews: 6 });
  assert.deepEqual([done.doc.comps.length, done.doc.mapViews, done.doc.lat], [3, 6, 47.8]);
  assert.equal((await s.listVisualJobs(LOC, { since: new Date(Date.now() + 60000).toISOString() })).length, 0);
  assert.equal((await s.claimVisualJobs(LOC, job.addressKey)).length, 1);
  assert.equal((await s.claimVisualJobs(LOC, job.addressKey)).length, 0);
  assert.equal((await s.createVisualJob(job)).created, true, "a finished house can be looked at again");
});
