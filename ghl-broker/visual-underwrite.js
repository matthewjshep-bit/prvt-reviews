// visual-underwrite.js — a house an agent names goes to Grok Bot, which looks
// at the sold map in its own browser and sends comps back (2026-12-28).
//
// Out: one POST to the Bot routine's webhook with the job id and the address.
// Never who the agent is or what they said. Back: the connector in
// routes/visual-underwrite.js. Our code re-checks every comp
// (shared/visual-underwrite.js) and only passed ones reach the Comps pane.
// Its ARV and rehab go on the house's unpriced draft (feedOffer), where the offer
// form opens on them and the saved formula gives the number. Nothing here texts,
// sends or approves a price. Off unless VISUAL_UNDERWRITE_ENABLED=true.

import { fetchBarriers } from "./site-context.js";
import { geocodeAddress } from "./geocode.js";
import { recordError } from "./app-errors.js";
import { bigBarrierLines } from "./shared/same-side.js";
import { addressKey, oneAgentsHouse, parseUsAddress } from "./shared/us-address.js";
import { startedByPerson, effectiveStatus } from "./shared/offer-status.js";
import { closedForQuiet, toldWePass } from "./shared/held-underwrites.js";
import { grokOffersOn, anotherLookOn } from "./shared/offer-calc.js";
import { MOBILE_RX } from "./house-turned-down.js";
import { hasHouseNumber } from "./shared/mentioned-houses.js";
import { checkVisualComp, latestComps, normalizeSubject, visualOffer, visualVerdict, withSizeRehab, liftRehab } from "./shared/visual-underwrite.js";

const HOUR = 3600 * 1000;
export const RUN_LIMIT_MS = 3 * HOUR;         // no finish by then: timed_out
export const CHECK_STUCK_MS = 10 * 60 * 1000; // a deploy killed the check: run it again
export const SAME_HOUSE_MS = 30 * 24 * HOUR;
export const BLOCK_WAITS_MS = [HOUR, 3 * HOUR, 24 * HOUR]; // after the 1st, 2nd, 3rd block in a row: one house tries again, the same way
export const MAX_TRIES = 3;                   // a month, for one house, by itself
export const RETRY_AFTER_MS = 6 * HOUR;
export const AGAIN_MS = 24 * HOUR;            // a house looked at this lately isn't looked at again by itself
export const LOOK_BACK_MS = 60 * 24 * HOUR;   // drafts older than this aren't started by themselves
export const AT_ONCE = 3;                     // runs the sweep keeps open: the site sees one person browsing, not a crowd
const LIVE = new Set(["queued", "running", "checking"]);
const DIED = new Set(["failed", "timed_out", "blocked"]);

export function visualConfig(env = process.env) {
  const url = String(env.GROK_WEBHOOK_URL || "").trim();
  return {
    enabled: env.VISUAL_UNDERWRITE_ENABLED === "true",
    webhookUrl: /^https:\/\//.test(url) ? url : "",
    webhookKey: String(env.GROK_WEBHOOK_KEY || "").trim(),
    connectorKey: String(env.GROK_CONNECTOR_KEY || "").trim(),
    dailyCap: Math.min(200, Math.max(0, Math.floor(Number(env.VISUAL_UNDERWRITE_DAILY_CAP ?? 5)) || 0)),
  };
}
/**
 * Blocks in a row since a run last got through, and how long to wait after the
 * newest. Runs already open when a block came are the same block, and prove
 * nothing if they finish. Getting through = started after it, back with comps.
 */
function blockState(jobs, now) {
  const at = (j) => Date.parse(j.updatedAt), from = (j) => Date.parse(j.createdAt);
  let inARow = 0, last = 0;
  for (const j of jobs.filter((x) => x.status === "blocked" || (["done", "review"].includes(x.status) && x.doc?.comps?.length)).sort((a, b) => at(a) - at(b))) {
    if (j.status !== "blocked") { if (from(j) > last) inARow = 0; }
    else { if (!inARow || from(j) > last) inARow++; last = at(j); }
  }
  return { inARow, paused: inARow > 0 && now - last < BLOCK_WAITS_MS[Math.min(inARow, BLOCK_WAITS_MS.length) - 1] };
}
// Finished before `redoBefore`: that look no longer counts.
const lookedBefore = (j, redoBefore) => Boolean(redoBefore) && ["done", "review"].includes(j.status) && Date.parse(j.createdAt) < Date.parse(redoBefore);
export const visualReady = (c) => Boolean(c.enabled && c.webhookUrl && c.webhookKey && c.connectorKey.length >= 24);

/**
 * startVisualUnderwrite({ store, locationId, address, lat, lng, contactId, offerId, byHand })
 *   → { job } | { skipped }
 *
 * One live job a house. By itself: not again within a day, at most MAX_TRIES dead
 * runs a month, and not while a site's block pauses it. A person's press goes past those.
 */
export async function startVisualUnderwrite({ store, locationId, address, lat = null, lng = null, contactId = null, offerId = null, byHand = false, redoBefore = "", deps = {} }) {
  const cfg = deps.config || visualConfig();
  if (!visualReady(cfg)) return { skipped: "visual comps are off" };
  const parsed = parseUsAddress(address);
  if (!parsed.houseNo || !(parsed.city || parsed.zip)) return { skipped: "needs a full street address" };
  const now = (deps.now || Date.now)();
  const key = addressKey(address);
  const recent = await store.listVisualJobs(locationId, { since: new Date(now - SAME_HOUSE_MS).toISOString() });
  const tries = recent.filter((j) => j.addressKey === key && !lookedBefore(j, redoBefore));
  const died = tries.filter((j) => DIED.has(j.status));
  const here = tries.find((j) => LIVE.has(j.status) || (!DIED.has(j.status) && now - Date.parse(j.createdAt) < AGAIN_MS)) || (died.length >= MAX_TRIES ? died[0] : null);
  if (!byHand && here) return { skipped: "already looked at", job: here };
  const block = blockState(recent, now);
  if (!byHand && block.paused) return { skipped: "paused after a site blocked the browser" };
  if (recent.filter((j) => now - Date.parse(j.createdAt) < 24 * HOUR).length >= cfg.dailyCap) return { skipped: `daily cap reached (${cfg.dailyCap})` };

  const room = block.inARow ? 1 : AT_ONCE; // until one gets through, one house at a time
  if (!byHand && recent.filter((j) => LIVE.has(j.status)).length >= room) return { skipped: `${room} already open` }; // the sweep starts it when one is done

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

/**
 * feedOffer({ store, job }) → how many drafts took the numbers
 *
 * The Bot's ARV and rehab, on this house's draft as `draft.grok`. Never on one a
 * person has priced or started, and a luxury lot isn't priced this way. An old price
 * the app made stays where it is, and the offer goes on Grok's (Matt, 2026-12-29). cashAmount stays empty, so everything that
 * texts still sees a house with no price until a person saves one.
 */
export async function feedOffer({ store, job }) {
  const settings = (await store.getOfferSettings(job.locationId)) || {};
  const n = liftRehab(withSizeRehab(job?.doc?.numbers, job?.doc?.subject), settings);
  if (!n || (!(n.arv > 0) && n.rehab == null)) return 0;
  const rows = await store.listOffers(job.locationId, { contactId: job.contactId || null, limit: 5000, lean: true });
  const here = rows.filter((o) => (o.status === "draft" || closedForQuiet(o) || toldWePass(o)) && o.address
    && (addressKey(o.address) === job.addressKey || (job.contactId && oneAgentsHouse(o.address, job.address))));
  let fed = 0;
  for (const row of here) {
    // The form may be saving this draft right now: write only over the copy we read.
    for (let i = 0; i < 3; i++) {
      const was = structuredClone(await store.getOffer(row.id));
      const d = was?.draft;
      const quiet = closedForQuiet(was) || toldWePass(was);
      if (!d || (was.status !== "draft" && !quiet) || startedByPerson({ ...was, status: "draft" }) || (d.grok?.jobId === job.id && (d.grok.rehab ?? null) === (n.rehab ?? null))
        || was.asset?.lane === "luxury" || was.underwriteModel) break;
      const offer = visualOffer({ address: was.address, arv: n.arv, rehab: n.rehab, askingPrice: d.inputs?.askingPrice, settings });
      const grok = { jobId: job.id, arv: n.arv, rehab: n.rehab, notes: n.notes, offer, at: new Date().toISOString(), ...(n.rehabFrom ? { rehabFrom: n.rehabFrom } : {}), ...(n.said != null ? { said: n.said } : {}), ...(n.listPrice != null ? { listPrice: n.listPrice } : {}) };
      const next = { ...was, draft: { ...d, grok } };
      if (quiet ? await store.updateOffer(was.id, next) : await store.replaceReviewDraft(was, next)) { fed++; break; }
    }
  }
  return fed;
}

/**
 * startMissingVisuals({ store, locationId }) → { started, fed, waiting }
 *
 * Every house gets looked at (Matt, 2026-12-28 and 29): each draft of the last
 * LOOK_BACK_MS, newest first, AT_ONCE at a time, a luxury lot and one a person
 * has priced or started included. Those two only get the run: the form shows
 * Grok's numbers beside theirs, and feedOffer never writes on them. A house that
 * comes up again on a new draft gets a fresh look, and the last one's numbers
 * until it's back. deps.completeHouse finishes an address with no town.
 * With grokOffers.older on, a house closed only for going quiet gets one too, and stays closed.
 * So does one whose agent we told we're passing, with that box or grokOffers.anotherLook on: its number
 * goes on another-look.js's list, for a person to send or, with anotherLook on, to go by itself.
 * grokOffers.redoBefore (Matt, 2026-12-29, after Grok's repair rules changed): a look finished before it
 * doesn't count, so each unsent house gets one more. Not a luxury lot or a mobile home.
 * Open drafts first, then closed houses, luxury lots last.
 * Not an income or land model. The daily cap and a block's pause hold here too.
 */
export async function startMissingVisuals(o) {
  if (sweeping.has(o.locationId)) return { started: 0, fed: 0, waiting: 0 };
  sweeping.add(o.locationId);
  try { return await startMissing(o); } finally { sweeping.delete(o.locationId); }
}
const sweeping = new Set(); // the tick and a run that just ended can both ask for the next one
async function startMissing({ store, locationId, deps = {} }) {
  const out = { started: 0, fed: 0, waiting: 0 };
  if (!visualReady(deps.config || visualConfig())) return out;
  const now = (deps.now || Date.now)();
  const jobs = await store.listVisualJobs(locationId, { since: new Date(now - SAME_HOUSE_MS).toISOString() });
  let open = jobs.filter((j) => LIVE.has(j.status)).length;
  const saved = await store.getOfferSettings(locationId);
  const older = grokOffersOn(saved) && saved.grokOffers.older === true;
  const looks = anotherLookOn(saved); // either box: a house we told the agent we're passing on
  const book = await store.listOffers(locationId, { limit: 2000, lean: true });
  // A closed house with an offer or an outcome on another row can't send, so it isn't looked at.
  const settled = (o) => effectiveStatus(o) !== "draft" && book.some((x) => x.id !== o.id && x.contactId === o.contactId && x.address
    && effectiveStatus(x) !== "draft" && !closedForQuiet(x) && !(toldWePass(x) && toldWePass(o)) && oneAgentsHouse(x.address, o.address));
  const turn = (o) => (o.asset?.lane === "luxury" ? 2 : effectiveStatus(o) === "draft" ? 0 : 1);
  const rows = book
    .filter((o) => (effectiveStatus(o) === "draft" || ((toldWePass(o) ? looks : older && closedForQuiet(o)) && !o.anotherLook?.dismissed && (parseUsAddress(o.address).city || parseUsAddress(o.address).zip))) && !o.deal && !o.underwriteModel
      && hasHouseNumber(o.address) && now - (Date.parse(o.createdAt || "") || 0) < LOOK_BACK_MS && !settled(o))
    .sort((a, b) => turn(a) - turn(b) || String(b.createdAt).localeCompare(String(a.createdAt)));
  const seen = new Set();
  for (const o of rows) {
    await fillTown({ store, rows, o, completeHouse: deps.completeHouse });
    const key = addressKey(o.address);
    const mine = jobs.filter((j) => j.addressKey === key);
    const looked = mine.find((j) => j.doc?.numbers && ["done", "review"].includes(j.status));
    if (looked) out.fed += await feedOffer({ store, job: { ...looked, contactId: o.contactId } });
    const died = mine.filter((j) => DIED.has(j.status));
    // Looked at since this draft was made, or a moment before it: nothing new to see.
    const redoBefore = o.asset?.lane === "luxury" || MOBILE_RX.test(looked?.doc.numbers.notes || "") ? "" : saved?.grokOffers?.redoBefore || "";
    const seenIt = mine.filter((j) => !lookedBefore(j, redoBefore)).some((j) => LIVE.has(j.status) || (!DIED.has(j.status)
      && (Date.parse(j.createdAt) >= Date.parse(o.createdAt) || now - Date.parse(j.createdAt) < AGAIN_MS)));
    if (seen.has(key) || seenIt || died.length >= MAX_TRIES || died.some((j) => now - Date.parse(j.updatedAt) < RETRY_AFTER_MS)) continue;
    seen.add(key);
    if (open >= AT_ONCE) { out.waiting++; continue; }
    const r = await startVisualUnderwrite({ store, locationId, address: o.address, contactId: o.contactId, offerId: o.id, redoBefore, deps });
    if (r.job && !r.skipped) { out.started++; open++; }
    else if (/cap reached|paused|already open/.test(r.skipped || "")) { out.waiting++; break; }
  }
  return out;
}

// "819 S Rose St" has no town, so nobody can look it up. Finished on the draft
// itself, unless a person has started it or this agent's full row already exists.
async function fillTown({ store, rows, o, completeHouse }) {
  const p = parseUsAddress(o.address);
  if (!completeHouse || p.city || p.zip) return;
  const full = await completeHouse(o).catch(() => "");
  if (!full || rows.some((x) => x.id !== o.id && x.contactId === o.contactId && addressKey(x.address) === addressKey(full))) return;
  const was = structuredClone(await store.getOffer(o.id));
  if (!was || was.address !== o.address || startedByPerson(was)) return;
  const d = was.draft;
  const next = { ...was, address: full, ...(d ? { draft: { ...d, ...(d.address ? { address: full } : {}), inputs: { ...d.inputs, address: full } } } : {}),
    ...(was.autoUnderwrite ? { autoUnderwrite: { ...was.autoUnderwrite, address: full, typedAddress: was.autoUnderwrite.typedAddress || was.address } } : {}) };
  if (await store.replaceReviewDraft(was, next)) o.address = full;
}

/** Every comp against the rules, then the job's verdict. Safe to run twice. */
export async function checkVisualJob({ store, id, deps = {} }) {
  const job = await store.getVisualJob(id);
  if (job?.status !== "checking") return job;
  await feedOffer({ store, job }).catch((err) => recordError(store, { locationId: job.locationId, area: "visual-underwrite", err }));
  const geocode = deps.geocode || geocodeAddress;
  const exact = async (a) => {
    const g = await geocode(a, { minPrecision: "address" }).catch(() => null);
    return g ? { lat: g.lat, lng: g.lng } : null;
  };
  const d = job.doc;
  // Our own lookup of the address first: the point a form hands over can be a
  // town's middle, and every distance and "across the road" is measured from it.
  const point = await exact(job.address) || (d.lat != null && d.lng != null ? { lat: d.lat, lng: d.lng } : null);
  const barriers = point ? await (deps.fetchBarriers || fetchBarriers)({ subject: point, radiusMiles: 1 }).catch(() => null) : null;
  const lines = barriers?.context ? bigBarrierLines(barriers.context) : null;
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
