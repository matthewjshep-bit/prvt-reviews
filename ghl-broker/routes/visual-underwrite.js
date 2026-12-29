// routes/visual-underwrite.js — visual comps (ghl-broker/visual-underwrite.js).
// Mounted at /api/visual-underwrite.
//
//   GET  /api/visual-underwrite?address=   the latest job on a house (the app)
//   POST /api/visual-underwrite            { address, lat, lng } a person starts one (the app)
//   POST /api/visual-underwrite/mcp        the connector Grok Bot calls: get_job, submit_comp, finish_job
//
// The connector is MCP over plain JSON POSTs, no sessions, behind its own key
// (GROK_CONNECTOR_KEY). It reaches a job only by its id and can do nothing
// else in the app. Logs carry job ids and counts only.

import crypto from "node:crypto";
import express from "express";
import { store as liveStore } from "../store.js";
import { recordError } from "../app-errors.js";
import { addressKey } from "../shared/us-address.js";
import { VISUAL_DECISIONS, VISUAL_MAX_COMPS, VISUAL_RULES, normalizeSubject, normalizeVisualComp, normalizeVisualNumbers, withSizeRehab, liftRehab, listingOf, visualLine, visualOffer } from "../shared/visual-underwrite.js";
import { checkVisualJob, startMissingVisuals, startVisualUnderwrite, visualConfig, visualReady } from "../visual-underwrite.js";

const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const str = { type: "string" };
const n = { type: "number" };
const FACTS = { beds: n, baths: n, sqft: n, year_built: n, lot_sqft: n, material: str, stories: n };
const tool = (name, description, properties, required, annotations) => ({
  name, description, annotations,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
});
const WRITES = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export const TOOLS = [
  tool("get_job", "The house to find sold comps for, and the rules a comp must meet.", { job_id: str }, ["job_id"], { readOnlyHint: true, openWorldHint: false }),
  tool("submit_comp", "Save one home you opened. Leave out any fact the listing doesn't show; never guess. Sending the same address again replaces it.", {
    job_id: str, address: { ...str, description: "Full street address with city, state and ZIP" }, url: { ...str, description: "The Zillow listing link" }, zpid: str,
    sold_price: n, sold_date: { ...str, description: "YYYY-MM-DD" }, ...FACTS,
    decision: { ...str, enum: VISUAL_DECISIONS }, reason: { ...str, description: "The visible fact behind the decision" }, notes: str,
  }, ["job_id", "address", "url", "decision", "reason"], WRITES),
  tool("finish_job", "End the job. With done, send your ARV and rehab estimate: the answer is the offer our formula gives on them. Report that number as the offer, not one of your own. Use blocked the moment any site shows a CAPTCHA, login wall or access denial.", {
    job_id: str, status: { ...str, enum: ["done", "blocked", "failed"] }, map_views: { ...n, description: "How many map views you checked" },
    subject: { type: "object", description: "The house's own facts from its listing", properties: FACTS, additionalProperties: false }, reason: str,
    arv: { ...n, description: "What the house is worth fixed up, in whole dollars, from the comps you kept" },
    rehab: { ...n, description: "Your repair estimate in whole dollars; 0 only if it needs no work" },
    rehab_notes: { ...str, description: "What the photos show that the repair number covers" },
    list_price: { ...n, description: "What the house is listed for on Zillow today, in whole dollars, pending included; 0 if it isn't for sale" },
  }, ["job_id", "status"], WRITES),
];

const same = (a, b) => {
  const x = crypto.createHash("sha256").update(a).digest(), y = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(x, y);
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const no = (msg) => Object.assign(new Error(msg), { toolError: true });
const publicJob = (j, settings = null) => j && ({
  id: j.id, address: j.address, status: j.status, reason: j.doc.reason || "", counts: j.doc.counts || null, createdAt: j.createdAt,
  numbers: j.doc.numbers ? { ...liftRehab(j.doc.numbers, settings), offer: visualOffer({ address: j.address, ...liftRehab(j.doc.numbers, settings), settings: settings || {} }), listPrice: listingOf(j.doc.numbers).price ?? null } : null,
  line: visualLine({ status: j.status, counts: j.doc.counts, reason: j.doc.reason }),
  comps: ["done", "review"].includes(j.status)
    ? (j.doc.comps || []).map((c) => ({ address: c.address, url: c.url, price: c.price, saleDate: c.saleDate, verdict: c.verdict, reason: c.reason,
      failed: (c.checks || []).filter((k) => !k.note && (k.ok === false || (k.ok === null && !k.optional))).map((k) => k.detail),
      noted: (c.checks || []).filter((k) => k.note && k.ok === false).map((k) => k.detail) }))
    : [],
});

export default function createVisualUnderwriteRouter({ resolveLocation, store = liveStore, deps = {} }) {
  const router = express.Router();
  const config = () => deps.config || visualConfig();
  const route = (fn) => async (req, res) => {
    try { res.json(await fn(req, resolveLocation(req).locationId)); } catch (err) {
      const code = err.http || err.status || 500;
      if (code >= 500) console.error("visual underwrite error:", code, err.message);
      res.status(code).json({ error: err.message });
    }
  };

  router.get("/", route(async (req, locationId) => {
    const key = addressKey(req.query.address);
    const job = key ? (await store.listVisualJobs(locationId, { addressKey: key }))[0] : null;
    return { ready: visualReady(config()), job: publicJob(job, await store.getOfferSettings(locationId)) || null };
  }));

  router.post("/", route(async (req, locationId) => {
    const b = req.body || {};
    const coord = (v, max) => (v != null && v !== "" && Number.isFinite(Number(v)) && Math.abs(Number(v)) <= max ? Number(v) : null);
    const r = await startVisualUnderwrite({ store, locationId, address: String(b.address || "").trim().slice(0, 200), lat: coord(b.lat, 90), lng: coord(b.lng, 180), byHand: true, deps });
    return { job: publicJob(r.job) || null, skipped: r.skipped || null };
  }));

  const jobFor = async (id) => {
    const job = UUID.test(String(id || "")) ? await store.getVisualJob(String(id)) : null;
    if (!job) throw no("no such job");
    return job;
  };
  const calls = {
    async get_job({ job_id }) {
      const job = await jobFor(job_id);
      return { job_id: job.id, address: job.address, status: job.status, max_comps: VISUAL_MAX_COMPS, rules: {
        max_miles: VISUAL_RULES.miles, sold_within_days: VISUAL_RULES.soldDays, same_beds_and_baths: true, sqft_within: VISUAL_RULES.sqft,
        year_built_within: VISUAL_RULES.years, lot_within_percent: VISUAL_RULES.lotPct, same_side_of_freeways_highways_rail_and_water: true,
        ok_if_different: "Siding or exterior material, and ordinary streets or arterials in between. Mention them; don't reject a comp for them." },
        rehab_notes: "Start with the house's listing status today: for sale, pending, sold or off market.",
        list_price: "Send finish_job what Zillow lists the house for today as list_price, 0 if it isn't for sale. If you can't send that field, start rehab_notes with 'Listed at $450,000.' or 'Off market.' No offer goes out without it." };
    },
    async submit_comp({ job_id, ...raw }) {
      const job = await jobFor(job_id);
      const { comp, error } = normalizeVisualComp(raw);
      if (error) throw no(error);
      const saved = await store.addVisualComp(job.id, comp, VISUAL_MAX_COMPS);
      if (saved == null) throw no(job.status === "running" ? "this job has all the comps it can hold" : `this job is ${job.status}`);
      return { ok: true, saved };
    },
    async finish_job({ job_id, status, subject, map_views, reason, arv, rehab, rehab_notes, list_price }) {
      const job = await jobFor(job_id);
      const why = String(reason || "").replace(/\s+/g, " ").trim().slice(0, 200);
      if (!["done", "blocked", "failed"].includes(status)) throw no("status must be done, blocked or failed");
      let numbers = null, offer = null;
      if (status === "done") {
        const r = normalizeVisualNumbers({ arv, rehab, rehab_notes, list_price });
        if (r.error) throw no(r.error);
        if (r.numbers.arv || r.numbers.rehab != null) numbers = withSizeRehab(r.numbers, normalizeSubject(subject));
        // Asked for once: a run with no list price is still worth keeping, and its offer waits for a person.
        const { price, offMarket } = listingOf(numbers);
        if (numbers && !price && !offMarket && !job.doc.askedList && await store.moveVisualJob(job.id, ["running"], "running", { askedList: true })) {
          throw no("what is the house listed for on Zillow? Send this again with list_price in whole dollars, or 0 if it isn't for sale. If you can't send list_price, start rehab_notes with 'Listed at $450,000.' or 'Off market.'");
        }
        if (numbers) {
          const settings = await store.getOfferSettings(job.locationId);
          offer = visualOffer({ address: job.address, ...liftRehab(numbers, settings), settings });
        }
      }
      const moved = status === "done"
        ? await store.moveVisualJob(job.id, ["running"], "checking", { subject: normalizeSubject(subject), mapViews: Math.max(0, Math.floor(Number(map_views)) || 0), ...(numbers ? { numbers, offer } : {}) })
        : await store.moveVisualJob(job.id, ["running"], status, { reason: why });
      if (!moved) return { ok: true, status: job.status, note: "already finished", offer: job.doc.offer ?? null };
      console.log(`visual comps ${job.id}: ${moved.status}`);
      // Placing the comps on the map takes a while; the Bot isn't kept waiting,
      // and the 15-minute tick redoes a check that dies.
      // Then the next house starts, without waiting for the tick.
      const p = (status === "done" ? checkVisualJob({ store, id: job.id, deps }) : Promise.resolve())
        .then(() => (deps.startNext ? startMissingVisuals({ store, locationId: job.locationId, deps }) : null))
        .catch((err) => recordError(store, { locationId: job.locationId, area: "visual-underwrite", err }));
      deps.onCheck?.(p);
      return { ok: true, status: moved.status, ...(status === "done" ? { offer, ...(offer == null ? { note: "no offer: it needs both arv and rehab" } : {}) } : {}) };
    },
  };

  router.post("/mcp", async (req, res) => {
    const cfg = config();
    if (!cfg.enabled || cfg.connectorKey.length < 24) return res.status(404).json({ error: "not found" });
    const got = String(req.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
    if (!same(got, cfg.connectorKey)) return res.status(401).set("WWW-Authenticate", "Bearer").json({ error: "bad or missing key" });
    const m = req.body;
    const reply = (body) => res.json({ jsonrpc: "2.0", id: m?.id ?? null, ...body });
    if (!m || Array.isArray(m) || m.jsonrpc !== "2.0" || typeof m.method !== "string") return res.status(400).json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "one JSON-RPC message per request" } });
    if (m.id === undefined) return res.status(202).end(); // a notification
    if (m.method === "initialize") {
      const asked = m.params?.protocolVersion;
      return reply({ result: { protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0], capabilities: { tools: {} }, serverInfo: { name: "visual-comps", version: "1.0.0" } } });
    }
    if (m.method === "ping") return reply({ result: {} });
    if (m.method === "tools/list") return reply({ result: { tools: TOOLS } });
    if (m.method !== "tools/call") return reply({ error: { code: -32601, message: "method not found" } });
    const name = m.params?.name;
    if (!Object.hasOwn(calls, name)) return reply({ error: { code: -32602, message: "unknown tool" } });
    try {
      const out = await calls[name](m.params?.arguments || {});
      reply({ result: { content: [{ type: "text", text: JSON.stringify(out) }], isError: false } });
    } catch (err) {
      if (!err.toolError) console.error("visual underwrite connector error:", name, err.message);
      reply({ result: { content: [{ type: "text", text: err.toolError ? err.message : "something went wrong here; try once more" }], isError: true } });
    }
  });
  router.all("/mcp", (req, res) => res.status(405).set("Allow", "POST").end());

  return router;
}
