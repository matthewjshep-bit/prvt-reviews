import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "visual-"));
const { store } = await import("./store.js");
await store.init?.();
const { claimVisualComps, startVisualUnderwrite, sweepVisualJobs, visualConfig, visualReady } = await import("./visual-underwrite.js");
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

test("a house named twice at once is one run, and not again for a month", async () => {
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
