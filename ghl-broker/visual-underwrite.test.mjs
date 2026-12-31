import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "visual-"));
const { store } = await import("./store.js");
await store.init?.();
const { claimVisualComps, startMissingVisuals, startVisualUnderwrite, sweepVisualJobs, visualConfig, visualReady } = await import("./visual-underwrite.js");
const { default: createRouter } = await import("./routes/visual-underwrite.js");

const KEY = "k".repeat(32);
const config = { enabled: true, webhookUrl: "https://grok.test/hook", webhookKey: "hook-key", connectorKey: KEY, dailyCap: 50 };
const HOUSE = "14416 369th Ave SE, Sultan, WA 98294";
let n = 0;
const loc = () => `LOC-${++n}`;
const sent = [];
const deps = {
  config,
  fetch: async (url, init) => { sent.push({ url, init }); return { ok: true, status: 200 }; },
  geocode: async (a) => ({ lat: a.startsWith("999") ? 48.5 : 47.861, lng: -121.7 }),
  fetchBarriers: async () => ({ context: { roads: [], rail: [], water: [] } }),
};
const start = (locationId, over = {}) => startVisualUnderwrite({ store, locationId, address: HOUSE, lat: 47.86, lng: -121.7, contactId: "agent-secret", deps, ...over });

async function serve(t, more = {}) {
  let checking = null;
  const app = express();
  app.use(express.json());
  app.use("/v", createRouter({ store, resolveLocation: (req) => ({ locationId: req.query.location_id }), deps: { ...deps, onCheck: (p) => { checking = p; }, ...more } }));
  const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/v`;
  const rpc = (body, key = KEY) => fetch(`${base}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
  const call = async (name, args) => {
    const { result } = await (await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).json();
    return { error: result.isError, out: result.isError ? result.content[0].text : JSON.parse(result.content[0].text) };
  };
  return { base, rpc, call, settled: () => checking };
}
const comp = { address: "100 Main St, Sultan, WA 98294", url: "https://www.zillow.com/homedetails/x/123_zpid/", sold_price: 450000, sold_date: new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 10),
  beds: 3, baths: 2, sqft: 1500, year_built: 1980, decision: "keep", reason: "Same rambler style, 3 bed 2 bath" };
const subject = { beds: 3, baths: 2, sqft: 1500, year_built: 1980 };

test("it is off until every setting is there, and off sends nothing", async () => {
  assert.equal(visualReady(visualConfig({})), false);
  assert.equal(visualConfig({}).dailyCap, 5);
  assert.deepEqual(["200", "5000", "0", "infinite"].map((v) => visualConfig({ VISUAL_UNDERWRITE_DAILY_CAP: v }).dailyCap), [200, 200, 0, 0]);
  const env = { VISUAL_UNDERWRITE_ENABLED: "true", GROK_WEBHOOK_URL: "https://x.test", GROK_WEBHOOK_KEY: "a", GROK_CONNECTOR_KEY: KEY };
  assert.equal(visualReady(visualConfig(env)), true);
  for (const k of Object.keys(env)) assert.equal(visualReady(visualConfig({ ...env, [k]: "" })), false, k);
  sent.length = 0;
  assert.match((await start(loc(), { deps: { ...deps, config: { ...config, enabled: false } } })).skipped, /off/);
  assert.equal(sent.length, 0);
});

test("Grok gets the job and the address, never who the agent is", async () => {
  sent.length = 0;
  const { job } = await start(loc());
  assert.equal(job.status, "running");
  assert.deepEqual(JSON.parse(sent[0].init.body), { job_id: job.id, address: HOUSE });
  assert.equal(sent[0].init.headers.Authorization, "Bearer hook-key");
});

test("a house named twice at once is one run, and not again the same day", async () => {
  const l = loc();
  sent.length = 0;
  await Promise.all([start(l), start(l, { address: "14416 369th Avenue SE, Sultan, WA 98294" })]);
  assert.equal(sent.length, 1);
  const [job] = await store.listVisualJobs(l);
  await store.moveVisualJob(job.id, ["running"], "review");
  assert.match((await start(l)).skipped, /already/);
  assert.equal((await start(l, { byHand: true })).job.status, "running");
});

test("the daily cap holds, and a block pauses the ones that start themselves", async () => {
  const l = loc();
  const capped = { ...deps, config: { ...config, dailyCap: 1 } };
  const { job } = await start(l, { deps: capped });
  assert.match((await start(l, { address: "1 Oak St, Sultan, WA 98294", byHand: true, deps: capped })).skipped, /cap/);
  await store.moveVisualJob(job.id, ["running"], "blocked");
  assert.match((await start(l, { address: "2 Oak St, Sultan, WA 98294" })).skipped, /blocked/);
});

test("a webhook that refuses is a failed job, and one that times out stays open", async () => {
  const no = await start(loc(), { deps: { ...deps, fetch: async () => ({ ok: false, status: 429 }) } });
  assert.deepEqual([no.job.status, no.job.doc.reason], ["failed", "Grok answered 429"]);
  const slow = await start(loc(), { deps: { ...deps, fetch: async () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); } } });
  assert.equal(slow.job.status, "running");
});

test("comps come back through the connector, and only passed ones reach the pane, once", async (t) => {
  const s = await serve(t);
  const l = loc();
  const { job } = await start(l);
  const got = await s.call("get_job", { job_id: job.id });
  assert.equal(got.out.address, HOUSE);
  assert.equal(got.out.rules.same_material, undefined, "the Bot was told to drop comps for their siding");
  assert.match(got.out.rules.ok_if_different, /siding.*ordinary streets/i);
  assert.ok(!JSON.stringify(got).includes("agent-secret"));
  await Promise.all([
    s.call("submit_comp", { job_id: job.id, ...comp }),
    s.call("submit_comp", { job_id: job.id, ...comp, address: "999 Far Rd, Sultan, WA 98294", zpid: "9", url: "" }),
    s.call("submit_comp", { job_id: job.id, ...comp, address: "5 Elm St, Sultan, WA 98294", zpid: "5", url: "", sqft: undefined }),
    s.call("submit_comp", { job_id: job.id, ...comp, address: HOUSE, zpid: "7", url: "" }),
  ]);
  assert.equal((await s.call("finish_job", { job_id: job.id, status: "done", map_views: 6, subject })).out.status, "checking");
  await s.settled();
  assert.equal((await s.call("submit_comp", { job_id: job.id, ...comp })).error, true, "a finished job takes nothing more");
  assert.equal((await s.call("finish_job", { job_id: job.id, status: "failed" })).out.note, "already finished");

  const page = await (await fetch(`${s.base}?location_id=${l}&address=${encodeURIComponent(HOUSE)}`)).json();
  assert.equal(page.job.status, "review");
  assert.deepEqual(page.job.counts, { passed: 1, review: 1, rejected: 1, reference: 0 });
  assert.match(page.job.line, /1 passed, 1 to look at, 1 rejected/);
  const other = await (await fetch(`${s.base}?location_id=elsewhere&address=${encodeURIComponent(HOUSE)}`)).json();
  assert.equal(other.job, null);

  const taken = await claimVisualComps({ store, locationId: l, address: HOUSE });
  assert.deepEqual(taken.map((c) => [c.zpid, c.price, c.lat]), [["123", 450000, 47.861]]);
  assert.equal((await claimVisualComps({ store, locationId: l, address: HOUSE })).length, 0);
});

test("the connector speaks MCP and answers only its key", async (t) => {
  const s = await serve(t);
  assert.equal((await s.rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "wrong")).status, 401);
  const init = await (await s.rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).json();
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal((await s.rpc({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
  const { result } = await (await s.rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
  assert.deepEqual(result.tools.map((x) => x.name), ["get_job", "submit_comp", "finish_job"]);
  assert.equal((await fetch(`${s.base}/mcp`)).status, 405);
  assert.equal((await s.call("get_job", { job_id: "nope" })).out, "no such job");
  assert.equal((await (await s.rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "constructor" } })).json()).error.code, -32602);
  const off = await serve(t, { config: { ...config, enabled: false } });
  assert.equal((await off.rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" })).status, 404);
});

test("a block ends the job, and one that never answers is closed after three hours", async (t) => {
  const s = await serve(t);
  const a = (await start(loc())).job;
  assert.equal((await s.call("finish_job", { job_id: a.id, status: "blocked", reason: "press and hold" })).out.status, "blocked");
  const l = loc();
  const b = (await start(l)).job;
  assert.equal((await sweepVisualJobs({ store, locationId: l, deps })).timedOut, 0);
  assert.equal((await sweepVisualJobs({ store, locationId: l, deps: { ...deps, now: () => Date.now() + 4 * 3600000 } })).timedOut, 1);
  assert.equal((await store.getVisualJob(b.id)).status, "timed_out");
});

test("a check a deploy killed is done again", async () => {
  const l = loc();
  const { job } = await start(l);
  await store.moveVisualJob(job.id, ["running"], "checking", { subject: {}, mapViews: 5 });
  assert.equal((await sweepVisualJobs({ store, locationId: l, deps })).checked, 0);
  assert.equal((await sweepVisualJobs({ store, locationId: l, deps: { ...deps, now: () => Date.now() + 11 * 60000 } })).checked, 1);
  assert.equal((await store.getVisualJob(job.id)).status, "review");
});

/* ---- its ARV and rehab go on the offer ---- */
const FORMULA = { underwriteMode: "mao", maoPctOfArv: 70, wholesaleFee: 15000 };
const draftRow = (locationId, over = {}) => store.createOffer({ locationId, status: "draft", contactId: "agent-secret", address: HOUSE, cashAmount: null,
  autoUnderwrite: { held: ["ready for your comps"] }, draft: { cashPreview: null, inputs: { address: HOUSE, arv: 0, repairs: 0, askingPrice: 300000 } }, ...over });
const finish = async (s, job, over = {}) => {
  const r = await s.call("finish_job", { job_id: job.id, status: "done", map_views: 6, subject, arv: 500000, rehab: 60000, rehab_notes: "Kitchen, roof", list_price: 0, ...over });
  await s.settled();
  return r;
};

test("the Bot's ARV and rehab land on the unpriced draft, and our formula answers with the offer", async (t) => {
  const s = await serve(t);
  const l = loc();
  await store.saveOfferSettings(l, FORMULA);
  const row = await draftRow(l);
  const { job } = await start(l);
  assert.equal((await finish(s, job)).out.offer, 275000); // 70% of 500k, less 60k and the 15k fee
  const o = await store.getOffer(row.id);
  assert.deepEqual([o.draft.grok.arv, o.draft.grok.rehab, o.draft.grok.offer, o.draft.grok.notes], [500000, 60000, 275000, "Kitchen, roof"]);
  assert.equal(o.status, "draft");
  assert.equal(o.cashAmount, null, "nothing that texts sees a price until a person saves one");
  const page = await (await fetch(`${s.base}?location_id=${l}&address=${encodeURIComponent(HOUSE)}`)).json();
  assert.equal(page.job.numbers.offer, 275000);
});

test("a draft someone has priced, a luxury lot, a sent offer and another agent's draft are left alone", async (t) => {
  const s = await serve(t);
  const l = loc();
  await store.saveOfferSettings(l, FORMULA);
  const rows = await Promise.all([
    draftRow(l, { cashAmount: 250000 }),
    draftRow(l, { draft: { letterTerms: [], inputs: { address: HOUSE, arv: "480,000", repairs: "" } } }),
    draftRow(l, { asset: { type: "sfr", lane: "luxury" } }),
    draftRow(l, { status: "sent" }),
    draftRow(l, { contactId: "someone-else" }),
    draftRow(l, { address: "9 Oak St, Sultan, WA 98294" }),
  ]);
  const { job } = await start(l);
  await finish(s, job);
  for (const r of rows) assert.equal((await store.getOffer(r.id)).draft.grok, undefined);
});

test("a number that isn't dollars is refused, one missing gives no offer, and a block feeds nothing", async (t) => {
  const s = await serve(t);
  const l = loc();
  await store.saveOfferSettings(l, FORMULA);
  const row = await draftRow(l);
  const { job } = await start(l);
  assert.match((await finish(s, job, { arv: 500 })).out, /whole dollars/);
  assert.match((await finish(s, job, { rehab: 60 })).out, /whole dollars/);
  const half = (await finish(s, job, { rehab: undefined, subject: { ...subject, sqft: undefined } })).out;
  assert.equal(half.offer, null);
  assert.match(half.note, /both/);
  assert.equal((await store.getOffer(row.id)).draft.grok.offer, null);

  const l2 = loc();
  const row2 = await draftRow(l2);
  const b = await start(l2);
  await s.call("finish_job", { job_id: b.job.id, status: "blocked", arv: 500000, rehab: 60000 });
  assert.equal((await store.getOffer(row2.id)).draft.grok, undefined);
});

const uwDraft = (locationId, address, over = {}) => store.createOffer({ locationId, contactId: "a1", address, status: "draft", cashAmount: null, draft: { address, inputs: {} },
  autoUnderwrite: { draftOnly: true, held: ["ready for your comps — you price it"] }, ...over });

test("every draft of an agent's house is looked at, a few at a time", async () => {
  const L = loc();
  for (const k of [1, 2, 3, 4]) await uwDraft(L, `${k}00 Birch St, Kent, WA 98031`);
  await uwDraft(L, "500 Birch St, Kent, WA 98031", { underwriteModel: "lot" });
  await uwDraft(L, "700 Birch St, Kent, WA 98031", { status: "new" });
  await uwDraft(L, "Birch St, Kent, WA 98031");
  const old = await uwDraft(L, "800 Birch St, Kent, WA 98031");
  await store.updateOffer(old.id, { ...old, createdAt: new Date(Date.now() - 90 * 86400000).toISOString() });
  assert.deepEqual(await startMissingVisuals({ store, locationId: L, deps }), { started: 3, fed: 0, waiting: 1 });
  assert.equal((await startMissingVisuals({ store, locationId: L, deps })).started, 0, "three are open");
  const [j, ...rest] = await store.listVisualJobs(L, {});
  await store.moveVisualJob(j.id, ["running"], "review", { numbers: { arv: 500000, rehab: 80000, notes: "" } });
  assert.equal((await startMissingVisuals({ store, locationId: L, deps })).started, 1, "the fourth goes when one is done");
  assert.ok((await store.listVisualJobs(L, {})).every((x) => /^[1-4]00 /.test(x.address)));
  // Another agent's draft on a house already looked at takes the same numbers, with no new run.
  const other = await uwDraft(L, j.address, { contactId: "a2" });
  await startMissingVisuals({ store, locationId: L, deps });
  assert.equal((await store.getOffer(other.id)).draft.grok.arv, 500000);
  assert.equal((await store.listVisualJobs(L, {})).length, rest.length + 2);
});

test("a run that died is tried again later, three times in all, blocked runs included", async () => {
  const L = loc();
  await uwDraft(L, HOUSE);
  let now = Date.now();
  const at = { ...deps, now: () => now };
  const go = async () => (await startMissingVisuals({ store, locationId: L, deps: at })).started;
  const die = async (status) => { const [j] = await store.listVisualJobs(L, { active: true }); await store.moveVisualJob(j.id, ["running"], status, { reason: "x" }); };
  assert.equal(await go(), 1);
  await die("timed_out");
  assert.equal(await go(), 0, "not straight away");
  now += 7 * 3600000;
  assert.equal(await go(), 1);
  await die("blocked");
  now += 27 * 3600000;
  assert.equal(await go(), 1);
  await die("failed");
  now += 40 * 3600000;
  assert.equal(await go(), 0, "three tries");
});

test("a person's run got through after a block, and the rest still waited out the day", async () => {
  const L = loc();
  let now = Date.now();
  const at = { ...deps, now: () => now };
  const next = (n, over = {}) => start(L, { address: `${n} Elm St, Kent, WA 98031`, deps: at, ...over });
  const end = async (r, status, comps = []) => { await new Promise((s) => setTimeout(s, 5)); await store.moveVisualJob(r.job.id, ["running"], status, { comps }); await new Promise((s) => setTimeout(s, 5)); };
  const [hit, beside] = [await next(1), await next(2)];
  await end(hit, "blocked");
  await end(beside, "review", [comp]);
  assert.match((await next(3)).skipped, /blocked/, "a run already open when the block came proves nothing");
  await end(await next(4, { byHand: true }), "review");
  assert.match((await next(3)).skipped, /blocked/, "nor does one that found no comps");
  await end(await next(5, { byHand: true }), "review", [comp]);
  const on = await next(3);
  assert.equal(on.job.status, "running");
  await end(on, "blocked");
  assert.match((await next(6)).skipped, /blocked/, "a new block pauses them again");
});

test("one block stopped every house for a day; now one house tries again in an hour, one more three hours on, then the day", async () => {
  const L = loc();
  let now = Date.now();
  const at = { ...deps, now: () => now };
  const next = (n) => start(L, { address: `${n} Fir St, Kent, WA 98031`, deps: at });
  const wait = () => new Promise((s) => setTimeout(s, 5));
  const block = async (r) => { await wait(); await store.moveVisualJob(r.job.id, ["running"], "blocked"); await wait(); };
  const open = [await next(1), await next(2), await next(3)];
  for (const r of open) await block(r); // three open together, one block
  now += 50 * 60000;
  assert.match((await next(4)).skipped, /paused/);
  now += 20 * 60000;
  const second = await next(4);
  assert.equal(second.job.status, "running", "the first try, an hour on");
  assert.match((await next(5)).skipped, /already open/, "one house, not three");
  await block(second);
  assert.match((await next(5)).skipped, /paused/);
  now += 2 * 3600000;
  const third = await next(5);
  assert.equal(third.job.status, "running", "the second try, three hours on");
  await block(third);
  now += 20 * 3600000;
  assert.match((await next(6)).skipped, /paused/, "then the day");
  now += 5 * 3600000;
  assert.equal((await next(6)).job.status, "running");
});

test("a priced draft, one started by hand and a luxury lot were never looked at; now they are, and their own numbers stay", async (t) => {
  const s = await serve(t);
  const L = loc();
  await store.saveOfferSettings(L, FORMULA);
  const rows = [
    await uwDraft(L, "10 Alder St, Kent, WA 98031", { cashAmount: 300000 }),
    await uwDraft(L, "20 Alder St, Kent, WA 98031", { autoUnderwrite: undefined, contactId: null, draft: { letterTerms: [], inputs: { arv: "480,000" } } }),
    await uwDraft(L, "30 Alder St, Kent, WA 98031", { asset: { type: "sfr", lane: "luxury" } }),
  ];
  const before = await Promise.all(rows.map((r) => store.getOffer(r.id)));
  assert.equal((await startMissingVisuals({ store, locationId: L, deps })).started, 3);
  for (const j of await store.listVisualJobs(L, {})) await finish(s, j);
  await startMissingVisuals({ store, locationId: L, deps });
  assert.deepEqual(await Promise.all(rows.map((r) => store.getOffer(r.id))), before);
});

test("a house that came up again was never looked at twice; a new draft days later gets a fresh look", async () => {
  const L = loc();
  let now = Date.now();
  const at = { ...deps, now: () => now };
  const go = () => startMissingVisuals({ store, locationId: L, deps: at });
  await uwDraft(L, HOUSE);
  assert.equal((await go()).started, 1);
  const [j] = await store.listVisualJobs(L, {});
  await store.moveVisualJob(j.id, ["running"], "review", { numbers: { arv: 500000, rehab: 80000, notes: "" } });
  now += 5 * 86400000;
  assert.equal((await go()).started, 0, "the same draft isn't run every few days");
  const again = await uwDraft(L, HOUSE, { contactId: "a2" });
  await store.updateOffer(again.id, { ...again, createdAt: new Date(now).toISOString() });
  assert.deepEqual(await go(), { started: 1, fed: 1, waiting: 0 }, "the old numbers now, a new look on the way");
});

test("a street with no town sat there unlooked at; the town is filled in and it goes", async () => {
  const L = loc();
  const o = await uwDraft(L, "819 S Rose St");
  const stuck = await uwDraft(L, "362 Garfield");
  const mine = await uwDraft(L, "7 Main St", { draft: { letterTerms: [], inputs: { address: "7 Main St", arv: "480,000" } } });
  const full = { "819 S Rose St": "819 S Rose St, Seattle, WA 98108", "7 Main St": "7 Main St, Kent, WA 98032" };
  const r = await startMissingVisuals({ store, locationId: L, deps: { ...deps, completeHouse: async (x) => full[x.address] || "" } });
  assert.equal(r.started, 1);
  const now = await store.getOffer(o.id);
  assert.deepEqual([now.address, now.draft.inputs.address, now.autoUnderwrite.typedAddress], [full["819 S Rose St"], full["819 S Rose St"], "819 S Rose St"]);
  assert.equal((await store.getOffer(stuck.id)).address, "362 Garfield");
  assert.equal((await store.getOffer(mine.id)).address, "7 Main St", "a form you've started isn't edited under you");
});

test("a comp down the road read as a mile away because the form's map point was off", async (t) => {
  const L = loc();
  const { call, settled } = await serve(t);
  const { job } = await start(L, { lat: 47.88, lng: -121.7 });
  await call("submit_comp", { job_id: job.id, ...comp });
  await call("finish_job", { job_id: job.id, status: "done", subject, map_views: 1 });
  await settled();
  const [c] = (await store.getVisualJob(job.id)).doc.comps;
  assert.ok(c.distance < 0.1, `measured from our own lookup: ${c.distance}`);
});

test("houses named together all went to the browser at once; the ones past three wait for the sweep", async () => {
  const L = loc();
  const go = (n, over = {}) => start(L, { address: `${n}00 Cedar St, Kent, WA 98031`, ...over });
  for (const n of [1, 2, 3]) assert.ok((await go(n)).job);
  assert.match((await go(4)).skipped, /already open/);
  assert.ok(!(await go(5, { byHand: true })).skipped, "your own press goes");
});

test("an ARV with no repair number got no offer; now it takes the medium rehab for its size, never under 60k", async (t) => {
  const s = await serve(t);
  for (const [sqft, rehab, offer] of [[1500, 70000, 265000], [900, 60000, 275000], [2200, 100000, 235000]]) {
    const l = loc();
    await store.saveOfferSettings(l, FORMULA);
    const row = await draftRow(l);
    const { job } = await start(l);
    assert.equal((await finish(s, job, { rehab: undefined, rehab_notes: "", subject: { ...subject, sqft } })).out.offer, offer);
    const g = (await store.getOffer(row.id)).draft.grok;
    assert.deepEqual([g.rehab, g.rehabFrom, g.offer], [rehab, "size", offer]);
    assert.match(g.notes, /nobody has seen the condition/);
  }
});

test("a run finished before the fallback, with an ARV and no repairs, gets it on the next pass", async () => {
  const l = loc();
  await store.saveOfferSettings(l, FORMULA);
  const row = await draftRow(l);
  const { job } = await start(l);
  await store.moveVisualJob(job.id, ["running"], "review", { numbers: { arv: 500000, rehab: null, notes: "" }, subject: { sqft: 1500 } });
  const was = await store.getOffer(row.id);
  await store.updateOffer(row.id, { ...was, draft: { ...was.draft, grok: { jobId: job.id, arv: 500000, rehab: null, offer: null } } });
  assert.equal((await startMissingVisuals({ store, locationId: l, deps })).fed, 1);
  assert.equal((await store.getOffer(row.id)).draft.grok.rehab, 70000);
  assert.equal((await startMissingVisuals({ store, locationId: l, deps })).fed, 0, "once");
});

test("houses closed only because nobody wrote were never looked at; now they are, and stay closed", async (t) => {
  const s = await serve(t);
  const closed = (reason, over = {}) => ({ status: "we_passed", retired: { by: "held-sweep", reason, at: new Date().toISOString() }, ...over });
  const L = loc();
  await store.saveOfferSettings(L, FORMULA);
  const quiet = await uwDraft(L, "10 Birch St, Kent, WA 98031", closed("held 14 days and nothing since"));
  const quietBy = (by) => ({ code: "quiet", by, at: new Date().toISOString() });
  await uwDraft(L, "11 Birch St, Kent, WA 98031", closed("held 14 days and nothing since", { passReason: quietBy("held-sweep"), passNote: { status: "off" } }));
  await uwDraft(L, "12 Birch St, Kent, WA 98031", { ...closed(""), retired: { by: "needs-matt", reason: "no price three working days after it landed in Needs Matt" }, passReason: quietBy("needs-matt"), passNote: { status: "off" } });
  for (const [n, status] of [[14, "due"], [15, "drafted"]])
    await uwDraft(L, `${n} Birch St, Kent, WA 98031`, closed("held 14 days and nothing since", { passReason: quietBy("held-sweep"), passNote: { status } }));
  await uwDraft(L, "20 Birch St, Kent, WA 98031", closed("we told them we're passing on this house"));
  await uwDraft(L, "30 Birch St, Kent, WA 98031", closed("they unsubscribed"));
  await uwDraft(L, "40 Birch St, Kent, WA 98031", { status: "we_passed" });
  await uwDraft(L, "50 Birch St, Kent, WA 98031", closed("held 14 days and nothing since"));
  await uwDraft(L, "50 Birch St, Kent, WA", { status: "sent", cashAmount: 250000 });
  assert.equal((await startMissingVisuals({ store, locationId: L, deps })).started, 0, "not until older houses are on");
  await store.saveOfferSettings(L, { ...FORMULA, grokOffers: { enabled: true, older: true } });
  assert.equal((await startMissingVisuals({ store, locationId: L, deps })).started, 3);
  const looked = await store.listVisualJobs(L, {});
  assert.deepEqual(looked.map((j) => j.address.split(" ")[0]).sort(), ["10", "11", "12"], "never one with a pass note on its way");
  await finish(s, looked.find((j) => j.address.startsWith("10 ")));
  const o = await store.getOffer(quiet.id);
  assert.deepEqual([o.status, o.draft.grok.arv], ["we_passed", 500000]);
});

test("a house we told the agent we're passing on is priced too, and stays closed", async (t) => {
  const s = await serve(t);
  const L = loc();
  await store.saveOfferSettings(L, { ...FORMULA, grokOffers: { enabled: true, older: true } });
  const told = { status: "we_passed", retired: { by: "needs-matt", reason: "no price three working days after it landed in Needs Matt" }, passReason: { code: "quiet", by: "needs-matt" }, passNote: { status: "sent" } };
  const o = await uwDraft(L, "10 Birch St, Kent, WA 98031", told);
  await uwDraft(L, "20 Birch St, Kent, WA 98031", { ...told, anotherLook: { dismissed: new Date().toISOString() } });
  assert.equal((await startMissingVisuals({ store, locationId: L, deps })).started, 1);
  await finish(s, (await store.listVisualJobs(L, {}))[0]);
  const now = await store.getOffer(o.id);
  assert.deepEqual([now.status, now.draft.grok.arv, now.passNote.status], ["we_passed", 500000, "sent"]);
});

// 2026-12-31: Grok only priced these with "Older houses too" on. The another-look box prices them by itself.
test("with only the another-look box ticked, Grok prices a house we told the agent we're passing on and leaves one that just went quiet", async (t) => {
  await serve(t);
  const L = loc();
  const told = { status: "we_passed", retired: { by: "needs-matt", reason: "no price three working days after it landed in Needs Matt" }, passReason: { code: "quiet", by: "needs-matt" }, passNote: { status: "sent" } };
  await uwDraft(L, "10 Birch St, Kent, WA 98031", told);
  await uwDraft(L, "11 Birch St, Kent, WA 98031", { ...told, passNote: { status: "off" } });
  await store.saveOfferSettings(L, { ...FORMULA, grokOffers: { enabled: true } });
  assert.equal((await startMissingVisuals({ store, locationId: L, deps })).started, 0, "neither box ticked");
  await store.saveOfferSettings(L, { ...FORMULA, grokOffers: { enabled: true, anotherLook: true } });
  assert.equal((await startMissingVisuals({ store, locationId: L, deps })).started, 1);
  assert.deepEqual((await store.listVisualJobs(L, {})).map((j) => j.address.split(" ")[0]), ["10"], "the quiet one waits for Older houses too");
});

test("an old price the app made kept Grok's number off the house; a person's still does", async (t) => {
  const s = await serve(t);
  const l = loc();
  await store.saveOfferSettings(l, FORMULA);
  const old = await draftRow(l, { draft: { engine: { arv: 640000 }, inputs: { address: HOUSE, arv: 640000, repairs: 100000 } } });
  const mine = await draftRow(l, { contactId: "agent-secret", draft: { letterTerms: [], inputs: { address: HOUSE, arv: "480,000" } } });
  const told = await draftRow(l, { status: "we_passed", retired: { by: "held-sweep", reason: "held 14 days and nothing since" }, passNote: { status: "sent" }, draft: { letterTerms: [], inputs: { address: HOUSE, arv: "480,000" } } });
  const { job } = await start(l);
  await finish(s, job);
  const o = await store.getOffer(old.id);
  assert.deepEqual([o.draft.grok.arv, o.draft.inputs.arv], [500000, 640000]);
  for (const x of [mine, told]) assert.equal((await store.getOffer(x.id)).draft.grok, undefined);
});

test("Grok sat idle until the next tick; now the next house starts when one ends", async (t) => {
  const s = await serve(t, { startNext: true });
  const l = loc();
  await uwDraft(l, "100 Birch St, Kent, WA 98031");
  const { job } = await start(l);
  await finish(s, job);
  const jobs = await store.listVisualJobs(l, {});
  assert.deepEqual(jobs.map((j) => j.address).filter((a) => a.startsWith("100 ")), ["100 Birch St, Kent, WA 98031"]);
});

test("Grok's repairs came in low, so a set percent raises them, on drafts it already priced too", async (t) => {
  const s = await serve(t);
  const l = loc();
  await store.saveOfferSettings(l, FORMULA);
  const row = await draftRow(l);
  const { job } = await start(l);
  assert.equal((await finish(s, job, { arv: 395000, rehab: 70000 })).out.offer, 191500);
  assert.equal((await store.getOffer(row.id)).draft.grok.rehab, 70000);
  await store.saveOfferSettings(l, { ...FORMULA, grokOffers: { enabled: true, rehabPlus: 40 } });
  assert.equal((await startMissingVisuals({ store, locationId: l, deps })).fed, 1);
  const g = (await store.getOffer(row.id)).draft.grok;
  assert.deepEqual([g.rehab, g.said, g.offer], [98000, 70000, 163500]);
  assert.equal((await startMissingVisuals({ store, locationId: l, deps })).fed, 0, "once, never raised twice");
  const seen = await (await fetch(`${s.base}?location_id=${l}&address=${encodeURIComponent(HOUSE)}`)).json();
  assert.deepEqual([seen.job.numbers.rehab, seen.job.numbers.said, seen.job.numbers.offer], [98000, 70000, 163500]);

  const m = loc();
  await store.saveOfferSettings(m, { ...FORMULA, grokOffers: { enabled: true, rehabPlus: 40 } });
  const low = await draftRow(m);
  const second = (await start(m)).job;
  assert.equal((await finish(s, second, { rehab: 15000 })).out.offer, 275000);
  assert.equal((await store.getOffer(low.id)).draft.grok.rehab, 60000, "never under 60k");
});

test("Grok never said what the house is listed for; now it's asked once, and the price goes on the draft", async (t) => {
  const s = await serve(t);
  const l = loc();
  await store.saveOfferSettings(l, FORMULA);
  const row = await draftRow(l);
  const { job } = await start(l);
  assert.match((await s.call("get_job", { job_id: job.id })).out.list_price, /for sale/);
  assert.match((await finish(s, job, { list_price: undefined })).out, /list_price/);
  assert.match((await finish(s, job, { list_price: 875 })).out, /whole dollars/);
  assert.equal((await finish(s, job, { list_price: 450000 })).error, false);
  assert.equal((await store.getOffer(row.id)).draft.grok.listPrice, 450000);
  const page = await (await fetch(`${s.base}?location_id=${l}&address=${encodeURIComponent(HOUSE)}`)).json();
  assert.equal(page.job.numbers.listPrice, 450000);

  const m = loc();
  const second = (await start(m)).job;
  await finish(s, second, { list_price: undefined });
  assert.equal((await finish(s, second, { list_price: undefined })).error, false, "asked once; the run isn't lost over it");
  const third = (await start(loc())).job;
  assert.equal((await finish(s, third, { list_price: undefined, rehab_notes: "Listed active at $375K. Kitchen, roof" })).error, false, "its notes say it");
});

test("Grok's repair rules changed, and houses it had already priced kept the old numbers; each gets one more look, from the server", async () => {
  const l = loc();
  const home = await uwDraft(l, "1 Fir St, Kent, WA 98031");
  await uwDraft(l, "2 Fir St, Kent, WA 98031", { asset: { type: "sfr", lane: "luxury" } });
  await uwDraft(l, "3 Fir St, Kent, WA 98031");
  await uwDraft(l, "4 Fir St, Kent, WA 98031", { status: "sent" });
  const go = () => startMissingVisuals({ store, locationId: l, deps });
  const end = async (rehab) => { for (const j of await store.listVisualJobs(l, { active: true })) await store.moveVisualJob(j.id, ["running"], "review", { numbers: { arv: 500000, rehab, notes: j.address.startsWith("3 ") ? "A 1975 single-wide" : "" } }); };
  assert.equal((await go()).started, 3);
  await end(70000);
  await go();
  assert.equal((await go()).started, 0, "looked at once");
  await new Promise((r) => setTimeout(r, 5));
  await store.saveOfferSettings(l, { ...FORMULA, grokOffers: { enabled: true, redoBefore: new Date().toISOString() } });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal((await go()).started, 1, "not the luxury lot, the mobile home or the one that went out");
  assert.equal((await store.listVisualJobs(l, { active: true }))[0].address, "1 Fir St, Kent, WA 98031");
  await end(97000);
  assert.equal((await go()).started, 0, "one more look, not one a tick");
  assert.equal((await store.getOffer(home.id)).draft.grok.rehab, 97000);
});

test("the redo date is kept when another Grok setting is saved, and a bad one is dropped", async () => {
  const { normalizeGrokOffers, stampGrokOffers } = await import("./shared/offer-calc.js");
  const was = normalizeGrokOffers({ enabled: true, redoBefore: "2026-12-29T23:12:00Z" });
  assert.equal(stampGrokOffers({ enabled: true, dailyCap: 5 }, was).redoBefore, "2026-12-29T23:12:00.000Z");
  assert.equal(normalizeGrokOffers({ redoBefore: "soon" }).redoBefore, undefined);
});
