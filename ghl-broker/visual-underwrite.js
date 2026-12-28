// visual-underwrite.js — a house an agent names goes to Grok Bot, which looks
// at the sold map in its own browser and sends comps back (2026-12-28).
//
// Out: one POST to the Bot routine's webhook with the job id and the address.
// Never who the agent is or what they said. Back: the connector in
// routes/visual-underwrite.js. Our code re-checks every comp
// (shared/visual-underwrite.js) and only passed ones reach the Comps pane.
// Nothing here prices, texts or offers. Off unless VISUAL_UNDERWRITE_ENABLED=true.

import { fetchBarriers } from "./site-context.js";
import { geocodeAddress } from "./geocode.js";
import { recordError } from "./app-errors.js";
import { barrierLines } from "./shared/same-side.js";
import { addressKey, parseUsAddress } from "./shared/us-address.js";
import { checkVisualComp, latestComps, normalizeSubject, visualVerdict } from "./shared/visual-underwrite.js";

const HOUR = 3600 * 1000;
export const RUN_LIMIT_MS = 3 * HOUR;         // no finish by then: timed_out
export const CHECK_STUCK_MS = 10 * 60 * 1000; // a deploy killed the check: run it again
export const SAME_HOUSE_MS = 30 * 24 * HOUR;
export const BLOCK_PAUSE_MS = 24 * HOUR;

export function visualConfig(env = process.env) {
  const url = String(env.GROK_WEBHOOK_URL || "").trim();
  return {
    enabled: env.VISUAL_UNDERWRITE_ENABLED === "true",
    webhookUrl: /^https:\/\//.test(url) ? url : "",
    webhookKey: String(env.GROK_WEBHOOK_KEY || "").trim(),
    connectorKey: String(env.GROK_CONNECTOR_KEY || "").trim(),
    dailyCap: Math.min(100, Math.max(0, Math.floor(Number(env.VISUAL_UNDERWRITE_DAILY_CAP ?? 5)) || 0)),
  };
}
export const visualReady = (c) => Boolean(c.enabled && c.webhookUrl && c.webhookKey && c.connectorKey.length >= 24);

/**
 * startVisualUnderwrite({ store, locationId, address, lat, lng, contactId, offerId, byHand })
 *   → { job } | { skipped }
 *
 * One live job a house. By itself: not again within 30 days, and not for a day
 * after a site blocked the browser. A person's press goes past those two only.
 */
export async function startVisualUnderwrite({ store, locationId, address, lat = null, lng = null, contactId = null, offerId = null, byHand = false, deps = {} }) {
  const cfg = deps.config || visualConfig();
  if (!visualReady(cfg)) return { skipped: "visual comps are off" };
  const parsed = parseUsAddress(address);
  if (!parsed.houseNo || !(parsed.city || parsed.zip)) return { skipped: "needs a full street address" };
  const now = (deps.now || Date.now)();
  const key = addressKey(address);
  const recent = await store.listVisualJobs(locationId, { since: new Date(now - SAME_HOUSE_MS).toISOString() });
  const here = recent.find((j) => j.addressKey === key);
  if (!byHand && here && here.status !== "failed") return { skipped: "already looked at", job: here };
  if (!byHand && recent.some((j) => j.status === "blocked" && now - Date.parse(j.updatedAt) < BLOCK_PAUSE_MS)) return { skipped: "paused a day after a site blocked the browser" };
  if (recent.filter((j) => now - Date.parse(j.createdAt) < 24 * HOUR).length >= cfg.dailyCap) return { skipped: `daily cap reached (${cfg.dailyCap})` };

  const { job, created } = await store.createVisualJob({ locationId, address, addressKey: key, contactId, offerId, doc: { lat, lng, comps: [] } });
  if (!created) return { skipped: "already looking", job };
  // Running before the call goes out: the Bot can ask for the job before the webhook answers.
  await store.moveVisualJob(job.id, ["queued"], "running");
  try {
    const res = await (deps.fetch || globalThis.fetch)(cfg.webhookUrl, {
      method: "POST",
      redirect: "error",
      headers: { Authorization: `Bearer ${cfg.webhookKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ job_id: job.id, address }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return { job: await store.moveVisualJob(job.id, ["running"], "failed", { reason: `Grok answered ${res.status}` }) };
  } catch (e) {
    // A timeout may still have started the run, so the job stays open and the
    // three-hour limit closes it. Anything else never got there.
    if (e?.name !== "TimeoutError") return { job: await store.moveVisualJob(job.id, ["running"], "failed", { reason: "couldn't reach Grok" }) };
  }
  return { job: await store.getVisualJob(job.id) };
}

/** Every comp against the rules, then the job's verdict. Safe to run twice. */
export async function checkVisualJob({ store, id, deps = {} }) {
  const job = await store.getVisualJob(id);
  if (job?.status !== "checking") return job;
  const geocode = deps.geocode || geocodeAddress;
  const exact = async (a) => {
    const g = await geocode(a, { minPrecision: "address" }).catch(() => null);
    return g ? { lat: g.lat, lng: g.lng } : null;
  };
  const d = job.doc;
  const point = d.lat != null && d.lng != null ? { lat: d.lat, lng: d.lng } : await exact(job.address);
  const barriers = point ? await (deps.fetchBarriers || fetchBarriers)({ subject: point, radiusMiles: 1 }).catch(() => null) : null;
  const lines = barriers?.context ? barrierLines(barriers.context) : null;
  const subject = normalizeSubject(d.subject);
  const comps = [];
  for (const comp of latestComps(d.comps)) {
    if (addressKey(comp.address) === job.addressKey) continue;
    const compPoint = await exact(comp.address);
    const r = checkVisualComp({ subject, comp, point, compPoint, lines, now: (deps.now || Date.now)() });
    comps.push({ ...comp, lat: compPoint?.lat ?? null, lng: compPoint?.lng ?? null, distance: r.distance, verdict: r.decision, checks: r.checks });
  }
  const v = visualVerdict({ comps, mapViews: d.mapViews });
  return store.moveVisualJob(id, ["checking"], v.status, { comps, counts: v.counts, reason: v.reason });
}

/** Each tick: close runs that never finished, redo checks a deploy killed. */
export async function sweepVisualJobs({ store, locationId, deps = {} }) {
  const now = (deps.now || Date.now)();
  const open = await store.listVisualJobs(locationId, { active: true });
  let timedOut = 0, checked = 0;
  for (const j of open) {
    if (j.status === "checking") {
      if (now - Date.parse(j.updatedAt) < CHECK_STUCK_MS) continue;
      await checkVisualJob({ store, id: j.id, deps });
      checked++;
    } else if (now - Date.parse(j.createdAt) > RUN_LIMIT_MS) {
      if (await store.moveVisualJob(j.id, ["queued", "running"], "timed_out", { reason: "no answer in 3 hours" })) timedOut++;
    }
  }
  return { timedOut, checked };
}

/** What the pane takes: passed comps in its own shape, once. */
export async function claimVisualComps({ store, locationId, address }) {
  const jobs = await store.claimVisualJobs(locationId, addressKey(address));
  return jobs.flatMap((j) => (j.doc.comps || []).filter((c) => c.verdict === "passed").map((c) => ({
    id: `${j.id}-${c.zpid || addressKey(c.address)}`,
    zpid: c.zpid, address: c.address, price: c.price, beds: c.beds, baths: c.baths, sqft: c.sqft || 0, yearBuilt: c.yearBuilt,
    lat: c.lat, lng: c.lng, saleDate: c.saleDate, status: "sold", stories: c.stories, material: c.material, subdivision: null,
    url: c.url, photos: [], description: c.description, subjectKey: j.addressKey, subjectAddress: j.address, visualJobId: j.id,
  })));
}

/** The hook in the underwrite run: never waits, never throws, never changes the run. */
export function visualFromAgent(args) {
  Promise.resolve().then(() => startVisualUnderwrite(args)).then(
    (r) => { if (r?.job && !r.skipped) console.log(`visual comps ${r.job.id}: ${r.job.status}`); },
    (err) => recordError(args.store, { locationId: args.locationId, area: "visual-underwrite", err }),
  ).catch(() => {});
}
