// outreach-finished-seats.test.mjs — agents whose listings are all finished
// (Matt, 2026-12-28). `turnkeyShare` was there since October and never could
// have worked beside the listing check: it dropped every one of them for
// reading finished. Drives the real sweep with the pull, Zillow and the
// import stubbed.

import test from "node:test";
import assert from "node:assert/strict";
import { startOutreachSweep, _resetJobs } from "./outreach-sweep.js";
import { streetKey } from "./comps-zillow.js";
import { normalizeOpener, FINISHED_TEXT_SUGGESTION } from "./shared/outreach-opener.js";
import { standardText } from "./shared/standard-texts.js";
import { outboundDescriptor } from "./reply-agent.js";

const TEXT = "Hi {first}, {address} looks done. Any that aren't?";
let phone = 2065550100;
const agent = (key, { finished = false, year = 1970 } = {}) => ({ agentKey: key, status: "new", contactId: null, doc: {
  name: key, phone: String(phone++), distressedCount: finished ? 0 : 1, distressRule: "cut-or-old", listingCount: 1, ghl: {},
  hook: { address: `${phone} ${key} St, Kent, WA 98030`, price: 500000, score: 20, yearBuilt: year, ...(finished ? { turnkey: true } : { priceCut: true }) },
  ...(finished ? { turnkey: true } : {}) } });

async function sweep({ rows, zillow = {}, settings = {}, inGhl = [], dryRun = false, broken = false }) {
  _resetJobs();
  const cursors = new Map();
  const saved = [];
  const store = {
    listOutreachAgents: async () => rows, listOutreachPulls: async () => [],
    listOutreachBatches: async () => [], createOutreachBatch: async (_l, b) => ({ id: "b1", ...b }),
    getJobCursor: async (_l, n) => cursors.get(n) || null, setJobCursor: async (_l, n, v) => { cursors.set(n, v); },
    upsertOutreachAgents: async (_l, _b, list) => { saved.push(...list); },
  };
  const queries = [], imports = [], reads = [];
  const byStreet = new Map(rows.map((r) => [streetKey(r.doc.hook.address), r]));
  const deps = {
    runPull: async (_l, _c, q) => { queries.push(q); return { batchId: "b1", requestsUsed: 1, warnings: [] }; },
    screenListings: async ({ addresses }) => {
      if (!addresses.length) return new Map();
      reads.push(addresses);
      if (broken && addresses.some((a) => byStreet.get(streetKey(a)).doc.turnkey)) throw new Error("zillow is down");
      return new Map(addresses.map((a) => { const r = byStreet.get(streetKey(a)); return [streetKey(a), { status: "FOR_SALE", yearBuilt: r.doc.hook.yearBuilt,
        description: r.doc.turnkey ? "Beautifully remodeled, move-in ready." : "Needs work, bring your vision.", ...(zillow[r.agentKey] || {}) }]; }));
    },
    importAgents: async ({ agentKeys, createLimit }) => {
      const results = [];
      let n = 0;
      for (const k of agentKeys) {
        if (n >= createLimit) break;
        if (inGhl.includes(k)) { results.push({ agentKey: k, ok: true, skipped: "already in GHL" }); continue; }
        results.push({ agentKey: k, ok: true, action: "created" }); imports.push(k); n++;
      }
      return { results, imported: n, opened: n, warnings: [] };
    },
  };
  const job = startOutreachSweep({ locationId: "loc-fin", client: {}, store, deps, dryRun, saved: { rentcastApiKey: "k", rentcastMonthlyBudget: 1000,
    outreachAutopilot: { enabled: true, dailyCap: 0, turnkeyShare: 25, opener: { finishedExamples: [TEXT] }, distressCheck: { enabled: true }, ...settings } } });
  for (let i = 0; i < 200 && job.status === "running"; i++) await new Promise((r) => setTimeout(r, 5));
  return { job, imports, queries, reads, saved };
}
const many = (n, p, o) => Array.from({ length: n }, (_, i) => agent(`${p}${i}`, o));
const fin = (list) => list.filter((k) => k.startsWith("fin"));

test("agents with finished listings are a quarter of the day, though the listing check reads them as finished", async () => {
  const { job, imports } = await sweep({ rows: [...many(9, "hard"), ...many(20, "fin", { finished: true })] });
  assert.equal(job.status, "done", job.error);
  assert.equal(imports.length, 12);
  assert.equal(fin(imports).length, 3, "3 of 12");
  assert.equal(job.finished.made, 3);
});

test("the quarter is of the agents really opened, not of the ones the check or GHL threw out", async () => {
  const sold = Object.fromEntries(["hard0", "hard1", "hard2"].map((k) => [k, { status: "SOLD" }]));
  const { imports } = await sweep({ rows: [...many(9, "hard"), ...many(20, "fin", { finished: true })], zillow: sold, inGhl: ["hard3", "hard4", "hard5", "fin0"] });
  assert.equal(imports.filter((k) => k.startsWith("hard")).length, 3);
  assert.deepEqual(fin(imports), ["fin1"], "1 of 4, and one already in GHL doesn't use the seat");
});

test("under a daily cap the finished-listing seats are held for them, and the cap still stands", async () => {
  const { imports } = await sweep({ rows: [...many(20, "hard"), ...many(20, "fin", { finished: true })], settings: { dailyCap: 8 } });
  assert.equal(imports.length, 8);
  assert.equal(fin(imports).length, 2);
});

test("with no finished-listing text saved, or no share, none of them are kept, read or texted", async () => {
  for (const settings of [{ opener: {} }, { turnkeyShare: 0 }, { firstTouch: "ghl" }]) {
    const { job, imports, queries, reads } = await sweep({ rows: [...many(4, "hard"), ...many(4, "fin", { finished: true })], settings });
    assert.equal(fin(imports).length, 0);
    assert.equal(imports.length, 4, "the day goes on as before");
    assert.equal(queries[0].keepTurnkey, undefined);
    assert.equal(reads.length, 1, "no lookup spent on them");
    if (settings.opener) assert.ok(job.warnings.some((w) => /no first text of their own saved/.test(w)));
  }
});

test("a finished listing that's sold, a new build, or a bank's is still left out", async () => {
  const { imports } = await sweep({ rows: [...many(9, "hard"), ...many(4, "fin", { finished: true })],
    zillow: { fin0: { status: "PENDING" }, fin1: { yearBuilt: 2025 }, fin2: { description: "Bank-owned, remodeled." } } });
  assert.deepEqual(fin(imports), ["fin3"]);
});

test("one whose remarks say it needs work after all gets the usual first text", async () => {
  const { imports, saved } = await sweep({ rows: [...many(3, "hard"), agent("fin0", { finished: true })], zillow: { fin0: { description: "A true fixer, needs TLC." } } });
  assert.deepEqual(fin(imports), ["fin0"]);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].doc.turnkey, undefined);
  assert.equal(saved[0].doc.hook.turnkey, undefined, "the flag the text is chosen by");
  const dry = await sweep({ dryRun: true, rows: [...many(3, "hard"), agent("fin0", { finished: true })], zillow: { fin0: { description: "A true fixer, needs TLC." } } });
  assert.equal(dry.saved.length, 0, "a preview writes nothing");
});

test("a Zillow failure on the finished ones texts none of them and doesn't fail the day", async () => {
  const { job, imports } = await sweep({ rows: [...many(3, "hard"), ...many(3, "fin", { finished: true })], broken: true });
  assert.equal(job.status, "done");
  assert.equal(imports.length, 3);
  assert.equal(fin(imports).length, 0);
});

test("the saved finished-listing text reaches the draft, and nothing is saved until Matt saves one", () => {
  assert.deepEqual(normalizeOpener({}).finishedExamples, []);
  assert.deepEqual(normalizeOpener({ finishedExamples: [` ${TEXT} Thanks, Matt`, ""] }).finishedExamples, [TEXT]);
  const subject = { address: "1 Elm St, Kent, WA", county: "King", city: "Kent", variant: 0, house: { turnkey: true } };
  const say = (opener) => standardText({ kind: "outreach_open", name: "Dana", outbound: outboundDescriptor({ kind: "outreach_open", offer: null, subject, saved: { outreachAutopilot: { opener } } }) });
  assert.equal(say({ finishedExamples: [TEXT] }).text, "Hi Dana, 1 Elm St looks done. Any that aren't?");
  assert.equal(say({ finishedExamples: [FINISHED_TEXT_SUGGESTION] }).text,
    "Hi Dana, came across your listing at 1 Elm St. I'm looking in that pocket but it's probably too nice for me, I'm a local flipper after ones that need work for value add. Got anything like that coming up around Kent?");
});
