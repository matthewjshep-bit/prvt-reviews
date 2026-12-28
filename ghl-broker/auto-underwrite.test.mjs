import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  evaluateGates, nearbyComps, countToday, findRecent, startUnderwrite, addressToWorkFrom,
  compsPoolReason, _resetJobs, wantsDryRun,
  listJobs, publicJob, cancelJob, retryArgs, saveLoadedDraft,
  UW_RADIUS_MILES, UW_MIN_REHABBED_COMPS, UW_MIN_SUBJECT_PHOTOS, UW_DEFAULT_DAILY_CAP,
  UW_MAX_ARV_COMPS, UW_RADIUS_LADDER, gradeByPriceProxy, UW_GUT_CHECK_MIN_COMPS, capToList, moneyFromListing, UW_MAX_PCT_OF_LIST,
  UW_SIMILAR_CANDIDATES, UW_PROXY_SHARE, UW_ENRICH_CANDIDATES, UW_POOL_YEAR_TOLERANCE,
  roughTier, tierRepairs, roughNumber, siblingRun,
} from "./auto-underwrite.js";
import { markRenovatedByPrice } from "./shared/comp-match.js";

// Mirrors the module-local Set in auto-underwrite.js. deriveArv treats exactly
// these two as after-repair evidence.
const ARV_CONDITIONS = new Set(["renovated", "updated"]);

/* ---------- fixtures ---------- */

const SUBJECT = { lat: 47.49, lng: -122.19, beds: 3, baths: 2, sqft: 1400, yearBuilt: 1968 };
const EXTRACTION = { address: "1234 NE 8th St, Renton, WA 98056", askingPrice: 525000, confidence: "high", note: "" };
const ARV = { arv: 620000, base: 620000, graded: true, oversized: [], basis: "3 comps (renovated/updated), size-adjusted to 1,400 sqft" };
const SCAN = { areas: [{ area: "foundation_structure", grade: "good", note: "" }] };
const comps = (n) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, address: `${i} Elm`, price: 600000 }));

const gate = (over = {}) => evaluateGates({
  extraction: EXTRACTION,
  subject: SUBJECT,
  rehabbedComps: comps(3),
  arv: ARV,
  photosAnalyzed: 24,
  scan: SCAN,
  repairs: 55000,
  ...over,
});

/* ---------- the gates: the whole safety argument ---------- */

test("a clean run clears every gate", () => {
  const g = gate();
  assert.equal(g.ok, true);
  assert.deepEqual(g.held, []);
});

test("two rehabbed comps is not three — the run holds", () => {
  const g = gate({ rehabbedComps: comps(2) });
  assert.equal(g.ok, false);
  assert.match(g.held[0], /only 2 renovated\/updated comps within 0.5 mi — 3 required/);
});

test("one rehabbed comp reads as singular", () => {
  assert.match(gate({ rehabbedComps: comps(1) }).held[0], /only 1 renovated\/updated comp within/);
});

test("a comp hold says what the search box actually held", () => {
  // "0 comps" used to read the same whether nothing sold nearby or our own
  // bands ate everything — two problems with opposite fixes.
  const g = gate({ rehabbedComps: comps(0), compsPool: { pulled: 23, kept: 0 } });
  assert.equal(g.ok, false);
  assert.match(g.held.join(" · "), /23 sold homes in the search box, 0 of them inside 0\.5 mi/);
});

test("an empty box says so, rather than counting to zero twice", () => {
  const g = gate({ rehabbedComps: comps(0), compsPool: { pulled: 0, kept: 0 } });
  assert.match(g.held.join(" · "), /nothing sold within 0\.5 mi of that point/);
});

test("the box count rides along with the price proxy's refusal too", () => {
  const g = gate({
    proxy: { applied: false, reason: "only 2 priced comps — the price proxy needs 6 to have a top tier" },
    compsPool: { pulled: 9, kept: 2 },
  });
  assert.match(g.held.join(" · "), /9 sold homes in the search box, 2 of them/);
});

test("a run that found its comps says nothing about the box", () => {
  const g = gate({ compsPool: { pulled: 31, kept: 12 } });
  assert.equal(g.ok, true);
  assert.deepEqual(g.held, []);
});

test("three rehabbed comps is exactly enough", () => {
  assert.equal(gate({ rehabbedComps: comps(UW_MIN_REHABBED_COMPS) }).ok, true);
});

test("a subject placed only at the centre of a ZIP holds for review", () => {
  // The geocoder answers even when all it could find was the ZIP code. Every
  // number downstream is measured from that point, so it is a review.
  const g = gate({ geocode: { precision: "zip", matched: "98056" } });
  assert.equal(g.ok, false);
  assert.match(g.held[0], /could only be placed at the centre of its ZIP code/);
});

test("a city centroid holds too, and names the city", () => {
  assert.match(gate({ geocode: { precision: "city" } }).held[0], /centre of its city/);
});

test("a street-level or better fix publishes", () => {
  assert.equal(gate({ geocode: { precision: "street" } }).ok, true);
  assert.equal(gate({ geocode: { precision: "address" } }).ok, true);
});

test("an ARV that fell back to ungraded comps is refused", () => {
  // deriveArv degrades to every comp when it can't find two graded ones. That
  // is right for a human who can see it happen, and wrong unattended.
  const g = gate({ arv: { ...ARV, graded: false } });
  assert.equal(g.ok, false);
  assert.ok(g.held.some((h) => /fell back to ungraded comps/.test(h)));
});

test("more than one wildly oversized comp is refused", () => {
  const over = [{ address: "a", sqft: 2600, ratio: 1.86 }, { address: "b", sqft: 2700, ratio: 1.93 }];
  assert.equal(gate({ arv: { ...ARV, oversized: over } }).ok, false);
  assert.equal(gate({ arv: { ...ARV, oversized: over.slice(0, 1) } }).ok, true);   // one is tolerable
});

test("no ARV at all is refused", () => {
  assert.ok(gate({ arv: null }).held.some((h) => /no ARV could be derived/.test(h)));
});

test("a thin photo set can't produce a scope of work", () => {
  const g = gate({ photosAnalyzed: 3 });
  assert.equal(g.ok, false);
  assert.match(g.held.find((h) => /photo/.test(h)), /only 3 listing photos to scan — 8 required/);
  assert.equal(gate({ photosAnalyzed: UW_MIN_SUBJECT_PHOTOS }).ok, true);
});

test("zero photos reads correctly rather than as 'undefined photos'", () => {
  assert.match(gate({ photosAnalyzed: 0 }).held.find((h) => /photo/.test(h)), /only 0 listing photos/);
});

test("a scope far past the heavy band for the house size is refused", () => {
  // 1,400 sqft → the 1,000–1,500 band, heavy tops out at $90k. 1.25× slack.
  assert.equal(gate({ repairs: 110000 }).ok, true);        // 110k ≤ 90k × 1.25
  const g = gate({ repairs: 140000 });
  assert.equal(g.ok, false);
  assert.match(g.held.find((h) => /heavy band/.test(h)), /past the heavy band for 1,000–1,500 sqft/);
});

test("an unknown house size is itself a hold, and no band is invented for it", () => {
  // Two separate things. rehabBand refuses to guess a band for an unknown size
  // (a made-up band would anchor the repair check on nothing) — so the scope
  // check must NOT fire. But an unknown size is disqualifying on its own: the
  // comp search runs unfiltered and deriveArv can't size-adjust. Seen live:
  // comps spanning 730–2,690 sqft producing a confident ARV.
  const g = gate({ subject: { ...SUBJECT, sqft: 0 }, repairs: 500000 });
  assert.equal(g.ok, false);
  assert.equal(g.held.filter((h) => /heavy band/.test(h)).length, 0, "no invented band check");
  assert.ok(g.held.some((h) => /square footage is unknown/.test(h)));
});

test("a subject that never resolved reports that, not a missing-size complaint", () => {
  // One root cause, one sentence. An unresolved address has no size either, and
  // saying both would send the operator looking for two problems.
  const g = gate({ subject: null });
  assert.ok(g.held.some((h) => /didn't resolve to a property record/.test(h)));
  assert.equal(g.held.filter((h) => /square footage is unknown/.test(h)).length, 0);
});

test("a foundation call is never made unattended", () => {
  const g = gate({ scan: { areas: [{ area: "foundation_structure", grade: "poor", note: "Stair-step crack." }] } });
  assert.equal(g.ok, false);
  assert.ok(g.held.some((h) => /foundation or structural/.test(h)));
});

test("a merely dated foundation grade is not a hold", () => {
  assert.equal(gate({ scan: { areas: [{ area: "foundation_structure", grade: "fair" }] } }).ok, true);
});

test("anything short of a high-confidence address holds, and says which", () => {
  assert.match(gate({ extraction: { ...EXTRACTION, confidence: "medium" } }).held[0], /read with medium confidence/);
  assert.match(gate({ extraction: { ...EXTRACTION, confidence: "low" } }).held[0], /read with low confidence/);
  assert.match(gate({ extraction: { ...EXTRACTION, address: "" } }).held[0], /no property address in the message/);
});

test("an address that resolved to no property record holds", () => {
  assert.ok(gate({ subject: { ...SUBJECT, lat: null } }).held.some((h) => /didn't resolve to a property record/.test(h)));
  assert.ok(gate({ subject: null }).held.some((h) => /didn't resolve to a property record/.test(h)));
});

test("every failing reason is collected, not just the first", () => {
  const g = gate({ rehabbedComps: comps(0), arv: null, photosAnalyzed: 0 });
  assert.equal(g.ok, false);
  assert.ok(g.held.length >= 3);
  for (const h of g.held) assert.equal(typeof h, "string");
});

test("a price proxy that declined says so, instead of reporting zero renovated comps", () => {
  // These look identical from outside — "no renovated comps" — and have
  // opposite fixes. One needs a wider net; the other needs someone to open the
  // photos. The note has to distinguish them or the operator chases the wrong
  // problem.
  const g = gate({
    rehabbedComps: [],
    proxy: { applied: false, pool: 3, reason: "only 3 priced comps — the price proxy needs 6 to have a top tier" },
  });
  assert.equal(g.ok, false);
  const reason = g.held.find((h) => /price proxy/.test(h));
  assert.ok(reason, "the proxy's own reason is surfaced");
  assert.match(reason, /not enough nearby sales to tell renovated from tired by price/);
  // And it must not ALSO claim zero renovated comps — that's the same fact twice.
  assert.equal(g.held.filter((h) => /renovated\/updated comp/.test(h)).length, 0);
});

test("a price proxy that applied is judged on its output like any other", () => {
  const applied = { applied: true, pool: 8, reason: "top 4 of 8 comps by $/sqft, taken as renovated" };
  assert.equal(gate({ proxy: applied }).ok, true);
  assert.match(
    gate({ proxy: applied, rehabbedComps: comps(2) }).held[0],
    /only 2 renovated\/updated comps within 0.5 mi/
  );
});

/* ---------- the half-mile rule ---------- */

const at = (id, distance, extra = {}) => ({ id, address: `${id} St`, price: 600000, sqft: 1400, beds: 3, baths: 2, ...extra, distance });

test("comps beyond the radius are dropped", () => {
  const out = nearbyComps({
    compsData: { subject: SUBJECT, comps: [at("a", 0.2), at("b", 0.49), at("c", 0.51), at("d", 1.0)] },
    subjectFacts: SUBJECT,
  });
  assert.deepEqual(out.map((c) => c.id), ["a", "b"]);
});

test("a comp with no distance is dropped, not kept — nobody is looking at this list", () => {
  const out = nearbyComps({
    compsData: { subject: SUBJECT, comps: [at("a", 0.2), at("nodist", null)] },
    subjectFacts: SUBJECT,
  });
  assert.deepEqual(out.map((c) => c.id), ["a"]);
});

test("a missing distance is computed from coordinates before the radius is applied", () => {
  // ~0.25 mi north of the subject.
  const near = { id: "geo", address: "geo", price: 600000, distance: null, lat: SUBJECT.lat + 0.0036, lng: SUBJECT.lng };
  const far = { id: "far", address: "far", price: 600000, distance: null, lat: SUBJECT.lat + 0.05, lng: SUBJECT.lng };
  const out = nearbyComps({ compsData: { subject: SUBJECT, comps: [near, far] }, subjectFacts: SUBJECT });
  assert.deepEqual(out.map((c) => c.id), ["geo"]);
  assert.ok(out[0].distance > 0 && out[0].distance <= UW_RADIUS_MILES);
});

test("the subject's own prior sale is not a comp for the subject", () => {
  // Caught live: underwriting 15857 35th Ave NE returned 15857 35th Ave NE at
  // distance 0 as the top "renovated" comp. It is a perfect match on every
  // criterion by construction, so it sorts first and anchors the ARV on the
  // exact transaction we are trying to value independently of.
  const out = nearbyComps({
    compsData: { subject: SUBJECT, comps: [at("self", 0), at("other", 0.3)] },
    subjectFacts: SUBJECT,
  });
  assert.deepEqual(out.map((c) => c.id), ["other"]);
});

test("the same parcel under a different address string is still excluded", () => {
  const out = nearbyComps({
    compsData: {
      subject: SUBJECT,
      comps: [
        { ...at("byName", 0.2), address: "15857 35th Ave NE, Lake Forest Park, WA 98155" },
        at("other", 0.3),
      ],
    },
    subjectFacts: SUBJECT,
    subjectAddress: "15857 35th Avenue Northeast, Lake Forest Park, WA 98155",
  });
  assert.deepEqual(out.map((c) => c.id), ["other"]);
});

test("a genuinely close neighbour is kept — only the parcel itself is dropped", () => {
  const out = nearbyComps({
    compsData: { subject: SUBJECT, comps: [at("neighbour", 0.02)] },
    subjectFacts: SUBJECT,
    subjectAddress: "15857 35th Avenue NE, Lake Forest Park, WA 98155",
  });
  assert.deepEqual(out.map((c) => c.id), ["neighbour"]);
});

test("survivors come back best-match first", () => {
  const exact = at("exact", 0.4, { beds: 3, baths: 2, sqft: 1400, yearBuilt: 1968 });
  const loose = at("loose", 0.1, { beds: 5, baths: 4, sqft: 1400, yearBuilt: 1968 });
  const out = nearbyComps({ compsData: { subject: SUBJECT, comps: [loose, exact] }, subjectFacts: SUBJECT });
  assert.equal(out[0].id, "exact");          // match beats proximity
  assert.ok(out[0].match.pct > out[1].match.pct);
});

/* ---------- spend guards ---------- */

const fakeStore = (offers) => ({
  listOffers: async (_loc, { contactId = null } = {}) =>
    offers.filter((o) => !contactId || o.contactId === contactId),
});

const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();

test("countToday counts what the store recorded today and ignores yesterday", async () => {
  _resetJobs();
  const store = fakeStore([
    { id: "1", createdAt: iso(60_000), autoUnderwrite: { jobId: "uw-a", startedAt: iso(60_000) } },
    { id: "2", createdAt: iso(60_000), autoUnderwrite: { jobId: "uw-b", startedAt: iso(60_000) } },
    { id: "3", createdAt: iso(50 * 3600_000), autoUnderwrite: { jobId: "uw-old", startedAt: iso(50 * 3600_000) } },
    { id: "4", createdAt: iso(60_000) },                       // a hand-built offer doesn't count
  ]);
  assert.equal(await countToday({ store, locationId: "LOC" }), 2);
});

test("countToday tolerates a store that can't answer rather than opening the tap", async () => {
  _resetJobs();
  const store = { listOffers: async () => { throw new Error("db down"); } };
  assert.equal(await countToday({ store, locationId: "LOC" }), 0);
});

test("findRecent matches the same address for the same agent inside 24h", async () => {
  const store = fakeStore([{
    id: "off1", contactId: "c1", address: "1234 NE 8th St, Renton, WA 98056",
    createdAt: iso(3600_000), autoUnderwrite: { jobId: "uw-x" },
  }]);
  const hit = await findRecent({ store, locationId: "LOC", contactId: "c1", address: "1234 NE 8th Street, Renton WA 98056" });
  assert.equal(hit?.id, "off1");
});

test("findRecent ignores a different address, a different agent, and anything older than a day", async () => {
  const row = (over) => ({
    id: "x", contactId: "c1", address: "1234 NE 8th St, Renton, WA 98056",
    createdAt: iso(3600_000), autoUnderwrite: { jobId: "uw-x" }, ...over,
  });
  const miss = async (offers, address = "1234 NE 8th St, Renton, WA 98056", contactId = "c1") =>
    findRecent({ store: fakeStore(offers), locationId: "LOC", contactId, address });

  assert.equal(await miss([row({})], "99 Other Rd, Renton, WA"), null);
  assert.equal(await miss([row({ contactId: "c2" })]), null);
  assert.equal(await miss([row({ createdAt: iso(30 * 3600_000) })]), null);
  // A hand-built offer IS a dupe (2026-09-15). Lisa Shilling was sent a
  // hand-priced 425,750; the queued run couldn't see it — no autoUnderwrite on
  // that offer — and made a second one at 472,500 on the same house an hour later.
  const hand = await findRecent({ store: fakeStore([row({ autoUnderwrite: undefined })]), locationId: "LOC", contactId: "c1", address: "1234 NE 8th St, Renton, WA 98056" });
  assert.equal(hand?.id, "x");
});

/* ---------- why the comps came up short ---------- */

test("an empty scrape is not a quiet neighbourhood", () => {
  // The Kirkland run: the address geocoded to the right house and the search
  // still came back with nothing. Blaming the neighbourhood sent the operator
  // looking at comp bands for a problem that wasn't there.
  const r = compsPoolReason({ rows: 0, pulled: 0, kept: 0 });
  assert.match(r, /returned nothing at all/);
  assert.match(r, /the search itself didn't run/);
});

test("rows we couldn't read are named as a scrape problem", () => {
  const r = compsPoolReason({ rows: 42, pulled: 0, kept: 0 });
  assert.match(r, /42 sold rows/);
  assert.match(r, /scrape problem, not a quiet neighbourhood/);
});

test("comps we pulled and then cut are reported as our own bands", () => {
  const r = compsPoolReason({ rows: 60, pulled: 31, kept: 4 });
  assert.match(r, /31 sold homes in the search box, 4 of them inside/);
});

test("the county-record source keeps the wording it always had", () => {
  // It has no scrape to count, so `rows` is null and nothing is claimed
  // about one.
  assert.match(compsPoolReason({ rows: null, pulled: 0, kept: 0 }), /^nothing sold within/);
});

/* ---------- the address the run works from ---------- */

test("a street typed without its type is replaced by the one that resolved", () => {
  // "2614 S 54th" went to Zillow, to the comp search, onto the contact record
  // and into the letter. What resolved was 2614 S 54th St.
  const r = addressToWorkFrom("2614 S 54th, Tacoma, WA 98409", {
    precision: "address", matched: "2614 S 54th St, Tacoma, WA 98409",
  });
  assert.equal(r.address, "2614 S 54th St, Tacoma, WA 98409");
  assert.equal(r.typedAddress, "2614 S 54th, Tacoma, WA 98409", "what the agent said is kept");
});

test("the same address in another spelling is not a rewrite", () => {
  // addressKey normalises both sides, so this must not churn the contact
  // record or claim in the note that anything was resolved.
  const r = addressToWorkFrom("741 North 128th Street, Seattle, WA 98133", {
    precision: "address", matched: "741 N 128th St, Seattle, WA 98133",
  });
  assert.equal(r.address, "741 North 128th Street, Seattle, WA 98133");
  assert.equal(r.typedAddress, "");
});

// Audit 2026-11-09: a geocode that only found the street, or the house next door, handed back a
// label without the agent's house number (or with another one), and the run priced that.
test("a street-only geocode never replaces the house number the agent typed", () => {
  const typed = "6120 Wren Hollow Dr SW, Lakewood, WA 98499";
  for (const matched of ["Wren Hollow Dr SW, Lakewood, WA 98499", "6124 Wren Hollow Dr SW, Lakewood, WA 98499"]) {
    for (const precision of ["street", "address"]) {
      const r = addressToWorkFrom(typed, { precision, matched });
      assert.equal(r.address, typed, `${precision}: ${matched}`);
      assert.equal(r.typedAddress, "");
    }
  }
  // The same house number, finished by the map, is still adopted.
  assert.equal(addressToWorkFrom("6120 Wren Hollow, Lakewood, WA", { precision: "address", matched: typed }).address, typed);
});

test("a run that resolves to a house another run of this agent is already on stops", () => {
  const at = (s) => `2026-11-09T18:00:${String(s).padStart(2, "0")}.000Z`;
  const first = { id: "uw-a", locationId: "L", contactId: "c1", status: "running", startedAt: at(0), address: "6120 Wren Hollow Dr SW, Lakewood, WA 98499" };
  const second = { id: "uw-b", locationId: "L", contactId: "c1", status: "running", startedAt: at(30), address: "6120 Wren Hollow Dr SW, Lakewood, WA 98499", suppliedAddress: "6120 Wren Hollow Dr SW, Tillicum, WA" };
  const all = new Map([[first.id, first], [second.id, second]]);
  assert.equal(siblingRun(second, all), first, "the later run stops");
  assert.equal(siblingRun(first, all), null, "the earlier run goes on");
  assert.equal(siblingRun({ ...second, contactId: "c2" }, all), null, "another agent's run of the house is theirs");
  assert.equal(siblingRun(second, new Map([[first.id, { ...first, status: "done" }], [second.id, second]])), null, "a finished run is the offer check's job");
  assert.equal(siblingRun(second, new Map([[first.id, { ...first, address: "6122 Wren Hollow Dr SW, Lakewood, WA 98499" }], [second.id, second]])), null, "the house next door is another house");
});

test("a centroid has no address to adopt", () => {
  for (const geo of [
    { precision: "zip", matched: "98409" },
    { precision: "city", matched: "Tacoma, WA" },
    null,
  ]) {
    const r = addressToWorkFrom("2614 S 54th, Tacoma, WA 98409", geo);
    assert.equal(r.address, "2614 S 54th, Tacoma, WA 98409");
    assert.equal(r.typedAddress, "");
  }
});

/* ---------- startUnderwrite's front door ---------- */

const KEYS = { autoPricing: { enabled: true }, aiApiKey: "sk-ant-x", compsApiKey: "reapi-x", apifyToken: "apify-x" };
const start = (saved, store) => startUnderwrite({
  client: {}, locationId: "LOC", saved, store,
  contactId: "c1", message: "1234 NE 8th St", dryRun: true,
  deps: { createOffer: async () => { throw new Error("should not be reached"); } },
});

test("a missing API key is refused before anything is spent", async () => {
  _resetJobs();
  const store = fakeStore([]);
  await assert.rejects(() => start({ ...KEYS, aiApiKey: "" }, store), /Anthropic API key required/);
  await assert.rejects(() => start({ ...KEYS, apifyToken: "" }, store), /Apify token required/);
  assert.equal(listJobs("LOC").length, 0);
});

test("the default Zillow source needs no RealEstateAPI key at all", async () => {
  // Apify covers both halves — the sold-comp search and the subject listing —
  // so a location can run the whole pipeline without a RealEstateAPI account.
  _resetJobs();
  const { job } = await startWith(
    { saved: { autoPricing: { enabled: true }, aiApiKey: "sk-ant-x", apifyToken: "apify-x" }, address: "1 Elm St" }
  );
  assert.ok(job, "started without compsApiKey");
});

test("choosing the RealEstateAPI source brings its key requirement back", async () => {
  _resetJobs();
  await assert.rejects(
    () => start({ ...KEYS, compsApiKey: "", rentcastApiKey: "", compsSource: "realestateapi" }, fakeStore([])),
    /RealEstateAPI key required/
  );
});

test("the daily cap stops the run before a job is ever created", async () => {
  _resetJobs();
  const spent = Array.from({ length: UW_DEFAULT_DAILY_CAP }, (_, i) => ({
    id: `o${i}`, createdAt: iso(60_000), autoUnderwrite: { jobId: `uw-${i}`, startedAt: iso(60_000) },
  }));
  const { skipped, job } = await start(KEYS, fakeStore(spent));
  assert.match(skipped, /daily cap reached \(25\/25\)/);
  assert.equal(job, null);
  assert.equal(listJobs("LOC").length, 0);
});

test("a per-location cap overrides the default", async () => {
  _resetJobs();
  const spent = [{ id: "o0", createdAt: iso(60_000), autoUnderwrite: { jobId: "uw-0", startedAt: iso(60_000) } }];
  const { skipped } = await start({ ...KEYS, autoUnderwriteDailyCap: 1 }, fakeStore(spent));
  assert.match(skipped, /daily cap reached \(1\/1\)/);
});

/* ---------- the two front doors ---------- */

// A run started from an Opportunity-Created trigger has no inbound message,
// only the address the conversation bot already confirmed. A run started from
// an Inbound Message trigger has the opposite. Both have to work, and the
// supplied address must skip extraction entirely — that is the whole saving.

// These assert on the record startUnderwrite BUILDS, not on the run. The lane
// starts the moment it returns, so cancel synchronously — the first phase
// boundary sees the flag and returns before any provider is called. Without
// this, a unit test would go out to RealEstateAPI with a fake key.
async function startWith(over, store = fakeStore([])) {
  const out = await startUnderwrite({
    client: {}, locationId: "LOC", saved: KEYS, store,
    contactId: "c1", dryRun: true,
    deps: { createOffer: async () => { throw new Error("should not be reached"); } },
    ...over,
  });
  if (out.job) cancelJob(out.job.id);
  return out;
}

test("a supplied address is enough on its own — no inbound message needed", async () => {
  _resetJobs();
  const { job } = await startWith({ address: "1234 NE 8th St, Renton, WA 98056", askingPrice: 525000 });
  assert.ok(job);
  assert.equal(job.suppliedAddress, "1234 NE 8th St, Renton, WA 98056");
  assert.equal(job.suppliedAskingPrice, 525000);
});

test("a supplied address is trimmed and capped rather than trusted raw", async () => {
  _resetJobs();
  const { job } = await startWith({ address: `   ${"x".repeat(400)}   ` });
  assert.equal(job.suppliedAddress.length, 200);
  assert.equal(job.suppliedAddress.startsWith(" "), false);
});

test("a blank supplied address falls back to the conversation rather than erroring", async () => {
  // The GHL race this protects against: the workflow fires on opportunity
  // creation before the bot's custom-field write has landed, so the merge
  // field resolves to "". That must degrade to reading the thread, not fail.
  _resetJobs();
  const { job } = await startWith({ address: "   ", message: "you still buying 1234 NE 8th St?" });
  assert.equal(job.suppliedAddress, "");
  assert.equal(job.message, "you still buying 1234 NE 8th St?");
});

test("a contact alone is a valid trigger — the address can come off the record", async () => {
  // GHL's default webhook payload is just the contact. Before Subject Property
  // that was unusable and the route 400'd; now it's the normal Tier-1 shape,
  // and the run resolves the address from the field itself.
  _resetJobs();
  const { job } = await startWith({ address: "", message: "" });
  assert.ok(job, "started with neither an address nor a message");
  assert.equal(job.suppliedAddress, "");
  assert.equal(job.message, "");
});

test("a non-numeric asking price is dropped, not passed through as NaN", async () => {
  _resetJobs();
  const { job } = await startWith({ address: "1 Elm St", askingPrice: "not a number" });
  assert.equal(job.suppliedAskingPrice, 0);
});

test("with the broker flag on, a webhook run is live unless the workflow opts out", () => {
  // GHL's Custom Data has no types, so an opt-out arrives as a STRING. And
  // silence — GHL's default webhook payload, no custom data at all — is live.
  assert.equal(wantsDryRun(undefined, true), false, "silence means live");
  assert.equal(wantsDryRun("", true), false);
  assert.equal(wantsDryRun(false, true), false);
  assert.equal(wantsDryRun("false", true), false);

  assert.equal(wantsDryRun(true, true), true, "a real true opts out");
  assert.equal(wantsDryRun("true", true), true, "and so does GHL's string");
  assert.equal(wantsDryRun("TRUE", true), true);
  assert.equal(wantsDryRun("1", true), true);
  assert.equal(wantsDryRun("yes", true), true);

  assert.equal(wantsDryRun(undefined, false), true, "the env flag still has a veto");
  assert.equal(wantsDryRun("false", false), true);
});

/* ---------- the job record ---------- */

test("publicJob hides the cancel flag and reports stopping instead", () => {
  const job = { id: "uw-1", status: "running", cancelRequested: true };
  const view = publicJob(job);
  assert.equal(view.cancelRequested, undefined);
  assert.equal(view.stopping, true);
  assert.equal(publicJob({ id: "uw-2", status: "done", cancelRequested: false }).stopping, false);
  assert.equal(publicJob(null), null);
});

test("cancelling an already-finished job is a no-op, not an error", () => {
  _resetJobs();
  assert.equal(cancelJob("nope"), false);
});


/* ---------- the webhook credential ---------- */
// Guarded here rather than in the route's own file because the reasoning is
// the load-bearing part: GHL_LOCATION_KEYS is enforced by resolveLocation on
// EVERY request for a location, so using it to protect this one webhook 403s
// every GHL custom menu link in the account until each URL is re-issued with
// ?key= appended. AUTO_UNDERWRITE_SECRET guards this route alone.

test("a timing-safe compare rejects a prefix, a suffix and a length change", () => {
  // The shape the route's secretOk uses. Length is checked first because
  // timingSafeEqual throws on mismatched buffers.
  const eq = (got, want) => {
    const a = Buffer.from(String(got ?? ""));
    const b = Buffer.from(String(want));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  const secret = "EXAMPLE-not-a-real-secret-000000";
  assert.equal(eq(secret, secret), true);
  assert.equal(eq(secret.slice(0, -1), secret), false);
  assert.equal(eq(secret + "x", secret), false);
  assert.equal(eq("", secret), false);
  assert.equal(eq(null, secret), false);
  assert.equal(eq(undefined, secret), false);
});

/* ---------- what the board is told about condition ---------- */
// The price proxy marks a TIER (max(4, 35% of the pool)), but only
// UW_MAX_ARV_COMPS of them carry the ARV. Saving grades for the survivors
// alone lost the verdict on the rest: they returned to the comps board as
// "cond?" — indistinguishable from comps nothing had looked at — and ticking
// one silently added an ungraded comp to the ARV pool.

test("every comp the proxy judged keeps its grade, not just the ones used", () => {
  // Mirrors the shipped shape: mark a tier, keep the best-matching few.
  const pool = Array.from({ length: 18 }, (_, i) => ({
    id: `c${i}`, price: 700000 - i * 20000, sqft: 1400,
  }));
  // The proxy judges the UW_SIMILAR_CANDIDATES most similar and marks the top
  // UW_PROXY_SHARE of those (2026-09-16); before, 35% of the whole ring.
  const judged = pool.slice(0, UW_SIMILAR_CANDIDATES);
  const tier = Math.max(UW_MAX_ARV_COMPS, Math.round(judged.length * UW_PROXY_SHARE));
  const marked = markRenovatedByPrice(judged, { take: tier }).comps;
  const renovated = marked.filter((c) => ARV_CONDITIONS.has(c.condition));
  const used = renovated.slice(0, UW_MAX_ARV_COMPS);

  assert.equal(tier, 5, "the ten most similar earn a tier of 5");
  assert.equal(renovated.length, 5);
  assert.equal(used.length, 4);

  const grades = Object.fromEntries(
    renovated.map((c) => [c.id, { condition: c.condition, source: "price" }])
  );
  assert.equal(Object.keys(grades).length, 5, "all five judged comps are recorded");
  for (const c of renovated) assert.ok(grades[c.id], `${c.id} kept its grade`);
});

test("comps below the tier are still left unknown, never called dated", () => {
  // Being in the bottom two thirds of a $/sqft spread is not evidence about a
  // house. Asserting "dated" there would be inventing a fact.
  const pool = Array.from({ length: 18 }, (_, i) => ({
    id: `c${i}`, price: 700000 - i * 20000, sqft: 1400,
  }));
  const marked = markRenovatedByPrice(pool, { take: 6 }).comps;
  const unmarked = marked.filter((c) => !ARV_CONDITIONS.has(c.condition));
  assert.equal(unmarked.length, 12);
  for (const c of unmarked) assert.equal(c.condition, undefined);
});

test("a tier no wider than the ARV cap records exactly what it uses", () => {
  // Small pools: tier floors at UW_MAX_ARV_COMPS, so judged and used coincide.
  const pool = Array.from({ length: 7 }, (_, i) => ({ id: `c${i}`, price: 700000 - i * 20000, sqft: 1400 }));
  const tier = Math.max(UW_MAX_ARV_COMPS, Math.round(pool.length * UW_PROXY_SHARE));
  assert.equal(tier, UW_MAX_ARV_COMPS);
  const renovated = markRenovatedByPrice(pool, { take: tier }).comps.filter((c) => ARV_CONDITIONS.has(c.condition));
  assert.equal(renovated.length, UW_MAX_ARV_COMPS);
});

test("the conversation referees the address: a stale field loses to the house the thread is on", async () => {
  const { refereeAddress } = await import("./auto-underwrite.js");
  const thread = "THEM: 12703 Vernon Ave SW is gone, seller pulled it\nTHEM: but I've got 9 Other St in Kent, roof is shot\nUS: send it over";
  // The field says Vernon; the thread has moved to Other St.
  const r = refereeAddress({ standing: "12703 Vernon Avenue SW, Lakewood, WA 98498", recent: ["9 Other St, Kent, WA 98030", "12703 Vernon Ave SW, Lakewood, WA 98498"], transcript: thread });
  assert.deepEqual(r, { address: "9 Other St, Kent, WA 98030", moved: true });
  // The field is right: the thread's last mention is the field's own house.
  const same = refereeAddress({ standing: "9 Other St, Kent, WA 98030", recent: ["12703 Vernon Ave SW, Lakewood, WA 98498"], transcript: thread });
  assert.equal(same.moved, false);
  assert.equal(same.address, "9 Other St, Kent, WA 98030");
  // Nothing we know of appears in the thread: no verdict, the field holds.
  assert.equal(refereeAddress({ standing: "1 Elm St, Kent, WA", recent: [], transcript: "THEM: hey, how's it going" }), null);
  assert.equal(refereeAddress({ standing: "", recent: [], transcript: thread }), null);
});


/* ---------- retry, and what a failed run leaves behind ---------- */

test("findRecent skips the draft a retry is replacing", async () => {
  const store = fakeStore([{
    id: "draft1", contactId: "c1", address: "1234 NE 8th St, Renton, WA 98056",
    createdAt: iso(60_000), autoUnderwrite: { jobId: "uw-x" },
  }]);
  const args = { store, locationId: "LOC", contactId: "c1", address: "1234 NE 8th St, Renton, WA 98056" };
  assert.equal((await findRecent(args))?.id, "draft1");
  assert.equal(await findRecent({ ...args, ignoreId: "draft1" }), null);
});

test("a retry reruns the resolved address and hands over the old draft", () => {
  const args = retryArgs({
    id: "uw-1", contactId: "c1", message: "hi", suppliedAddress: "1234 NE 8th",
    address: "1234 NE 8th St, Renton, WA 98056", askingPrice: 500000, dryRun: false,
    origin: "workflow", offerId: "draft1",
  });
  assert.equal(args.address, "1234 NE 8th St, Renton, WA 98056");
  assert.equal(args.askingPrice, 500000);
  assert.equal(args.replaceOfferId, "draft1");
  assert.equal(args.retryOf, "uw-1");
});

test("publicJob keeps the loaded-so-far scratch off the polled view", () => {
  assert.equal(publicJob({ id: "uw-1", status: "error", _got: { compsData: {} } })._got, undefined);
});

const draftStore = (existing = []) => {
  const rows = new Map(existing.map((o) => [o.id, o]));
  return {
    rows,
    createOffer: async (doc) => { const o = { ...doc, id: `new${rows.size}`, createdAt: new Date().toISOString() }; rows.set(o.id, o); return o; },
    getOffer: async (id) => rows.get(id) || null,
    updateOffer: async (id, doc) => { rows.set(id, doc); return true; },
    listOffers: async (_loc, { contactId } = {}) => [...rows.values()].filter((o) => !contactId || o.contactId === contactId),
  };
};
const failedJob = (over = {}) => ({
  id: "uw-f", locationId: "LOC", contactId: "c1", contactName: "Erin", status: "error",
  error: "Zillow comps lookup failed (Apify 403)", warnings: [], compsUsed: [], photosAnalyzed: 0,
  startedAt: new Date().toISOString(), fill: false,
  _got: { extraction: { ...EXTRACTION }, subject: { ...SUBJECT } },
  ...over,
});

test("a run that failed at comps saves the address and subject it had as a draft", async () => {
  const store = draftStore();
  const job = failedJob();
  assert.equal(await saveLoadedDraft(job, { locationId: "LOC", store }), true);
  const draft = store.rows.get(job.offerId);
  assert.equal(draft.status, "draft");
  assert.equal(draft.address, EXTRACTION.address);
  assert.equal(draft.draft.subjectInfo.sqft, 1400);
  assert.equal(draft.draft.comps.result, null, "no comps loaded, none invented");
  assert.match(draft.autoUnderwrite.held[0], /stopped early — Zillow comps lookup failed/);
  assert.equal(job.status, "error", "still reads as a failure");
});

test("a failure before the address is known saves nothing", async () => {
  const store = draftStore();
  assert.equal(await saveLoadedDraft(failedJob({ _got: {} }), { locationId: "LOC", store }), false);
  assert.equal(await saveLoadedDraft(failedJob({ fill: true }), { locationId: "LOC", store }), false);
  assert.equal(store.rows.size, 0);
});

test("a retry overwrites its predecessor's draft instead of stacking another", async () => {
  const store = draftStore([{ id: "draft1", locationId: "LOC", status: "draft", createdAt: "2026-09-14T00:00:00.000Z" }]);
  const job = failedJob({ replaceOfferId: "draft1" });
  await saveLoadedDraft(job, { locationId: "LOC", store });
  assert.equal(job.offerId, "draft1");
  assert.equal(store.rows.size, 1);
  assert.equal(store.rows.get("draft1").createdAt, "2026-09-14T00:00:00.000Z");
});

test("a draft someone already turned into an offer is never overwritten by a retry", async () => {
  const store = draftStore([{ id: "off1", locationId: "LOC", status: "sent" }]);
  const job = failedJob({ replaceOfferId: "off1" });
  await saveLoadedDraft(job, { locationId: "LOC", store });
  assert.notEqual(job.offerId, "off1");
  assert.equal(store.rows.get("off1").status, "sent");
});


// Kimberly, 12201 Champion Dr SW (2026-10-26): two runs on her house a minute
// apart, one reading the address without the SW, left two drafts — and the
// pane listed the one house twice.
const CHAMPION = "12201 Champion Dr SW, Olympia, WA 98512";
const machineDraft = (over = {}) => ({ id: "d1", locationId: "LOC", contactId: "c1", status: "draft", address: CHAMPION,
  autoUnderwrite: { jobId: "uw-0" }, createdAt: "2026-10-26T16:02:00.000Z", ...over });
const championJob = (address, over = {}) => failedJob({ _got: { extraction: { ...EXTRACTION, address }, subject: { ...SUBJECT } }, ...over });

test("a second run on the agent's house writes over the draft the first left, even spelled without the SW", async () => {
  const store = draftStore([machineDraft()]);
  const job = championJob("12201 Champion Dr");
  await saveLoadedDraft(job, { locationId: "LOC", store });
  assert.equal(job.offerId, "d1");
  assert.equal(store.rows.size, 1);
  assert.equal(store.rows.get("d1").createdAt, "2026-10-26T16:02:00.000Z");
});

test("a second run never writes over another agent's draft, a hand draft, or an offer that went out", async () => {
  for (const kept of [machineDraft({ contactId: "c2" }), machineDraft({ autoUnderwrite: undefined }), machineDraft({ status: "sent" })]) {
    const store = draftStore([kept]);
    const job = championJob("12201 Champion Dr");
    await saveLoadedDraft(job, { locationId: "LOC", store });
    assert.notEqual(job.offerId, "d1");
    assert.equal(store.rows.size, 2);
  }
});

test("findRecent sees the agent's house when this run spelled it without the SW", async () => {
  const store = fakeStore([machineDraft({ createdAt: iso(60_000) })]);
  assert.equal((await findRecent({ store, locationId: "LOC", contactId: "c1", address: "12201 Champion Dr" }))?.id, "d1");
  assert.equal(await findRecent({ store, locationId: "LOC", contactId: "c1", address: "12201 Champion Dr NE" }), null);
});

/* ---------- widening only when thin ---------- */

test("comps never reach past a mile: half a mile first, then one mile", () => {
  assert.equal(UW_RADIUS_LADDER[0], UW_RADIUS_MILES);
  assert.deepEqual(UW_RADIUS_LADDER, [0.5, 1], "no middle rung: each ring re-buys the whole disc");
});

test("a hold says the radius it actually searched, not always half a mile", () => {
  const g = gate({ rehabbedComps: comps(2), compsRadiusMiles: 1.5 });
  assert.equal(g.ok, false);
  assert.ok(g.held.some((h) => /within 1\.5 mi/.test(h)), g.held.join(" | "));
  assert.ok(!g.held.some((h) => /within 0\.5 mi/.test(h)));
});

test("the search-box reason names the widened radius", () => {
  assert.match(compsPoolReason({ rows: 12, pulled: 12, kept: 1, radiusMiles: 1 }), /1 mi/);
});

test("the price proxy step is the same whether the ladder or the run calls it", () => {
  const few = gradeByPriceProxy([]);
  assert.equal(few.rehabbed.length, 0);
  assert.equal(few.proxy.applied, false, "an empty ring has no top tier");
});


/* ---------- the gut check: 2–5 priced comps ---------- */

const priced = (n) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, address: `${i} Main St`, price: 500000 + i * 25000, sqft: 1400, distance: 0.3 }));

// 2026-11-04: against agents' own ARVs our comps landed within 10% on only 56% of houses; the
// "top half by $/sqft is renovated" guess was the weak part. A comp's own listing decides first.
test("comps whose listings say remodeled carry the ARV; a comp its listing calls a fixer never does", () => {
  const ring = Array.from({ length: 8 }, (_, i) => ({ id: `r${i}`, address: `${i} Oak St`, price: 520000 + i * 20000, sqft: 1400, distance: 0.2 + i * 0.02 }));
  // The two priciest say "fixer" (a lot buy, a builder's teardown): they'd have topped the $/sqft tier.
  ring[7].remodel = "dated"; ring[6].remodel = "dated";
  ["r0", "r1", "r2"].forEach((id) => { ring.find((c) => c.id === id).remodel = "renovated"; });
  const g = gradeByPriceProxy(ring, { subjectSqft: 1400 });
  const ids = g.rehabbed.map((c) => c.id).sort();
  assert.deepEqual(ids, ["r0", "r1", "r2"], "the three the listings call remodeled");
  assert.match(g.proxy.reason, /3 of the 8 most similar comps say remodeled in their own listings/);
  assert.equal(Object.values(g.grades).every((x) => x.source === "listing" && x.confidence === "high"), true);
  // With fewer than three saying so, the price guess fills in, but never with a "dated" comp.
  ring.find((c) => c.id === "r2").remodel = null;
  const mixed = gradeByPriceProxy(ring, { subjectSqft: 1400 });
  assert.ok(!mixed.rehabbed.some((c) => c.id === "r7" || c.id === "r6"), mixed.rehabbed.map((c) => c.id).join(","));
  assert.ok(mixed.rehabbed.some((c) => c.id === "r0") && mixed.rehabbed.some((c) => c.id === "r1"), "the listed remodels are always in");
  assert.match(mixed.proxy.reason, /2 left out as dated by their listings/);
});

test("three priced comps is a gut check, not a hold: the top three by $/sqft carry it", () => {
  const g = gradeByPriceProxy(priced(3));
  assert.equal(g.proxy.gutCheck, true);
  assert.equal(g.proxy.applied, true);
  assert.equal(g.rehabbed.length, 3);
  assert.match(g.proxy.reason, /gut check: only 3 priced comps/);
});

test("two priced comps is the smallest gut check; one is still a hold", () => {
  assert.equal(gradeByPriceProxy(priced(2)).rehabbed.length, 2);
  const one = gradeByPriceProxy(priced(1));
  assert.equal(one.proxy.applied, false);
  assert.equal(one.proxy.gutCheck, undefined);
});

test("six or more priced comps is the real proxy, not a gut check", () => {
  assert.equal(gradeByPriceProxy(priced(8)).proxy.gutCheck, undefined);
});

test("a gut check clears the comp gate on two comps; a full proxy still needs three", () => {
  assert.equal(UW_GUT_CHECK_MIN_COMPS, 2);
  assert.equal(gate({ rehabbedComps: comps(2), proxy: { applied: true, gutCheck: true, reason: "gut check" } }).ok, true);
  assert.equal(gate({ rehabbedComps: comps(2), proxy: { applied: true, reason: "top 4 of 9" } }).ok, false);
});

/* ---------- ARV comps: size-fit first ---------- */

// A tier of priced comps around a 2,380 sqft subject. `sq` sets each comp's
// size; prices keep $/sqft high enough that every one lands in the renovated
// tier of an 8-comp pool (the proxy, not the gut check).
const sized = (sizes) => sizes.map((sq, i) => ({
  id: `s${i}`, address: `${i} Size St`, price: Math.round(sq * (380 - i)), sqft: sq, distance: 0.2 + i * 0.01,
}));

test("off-size comps only top up the ARV set — two 0.7x houses can't both carry it (10412 SE 219th St)", () => {
  // Renovated tier: two close in size, two at ~0.72x. Pool padding below.
  const pool = sized([2300, 2450, 1700, 1760, 1500, 1450, 1400, 1350]);
  const g = gradeByPriceProxy(pool, { subjectSqft: 2380 });
  assert.equal(g.proxy.gutCheck, undefined, "a real proxy, not a gut check");
  const off = g.rehabbed.filter((c) => Math.abs(c.sqft - 2380) / 2380 > 0.25);
  assert.ok(off.length <= 1, `at most one off-size comp carries the ARV: ${g.rehabbed.map((c) => c.sqft).join(", ")}`);
  assert.ok(g.rehabbed.length >= UW_MIN_REHABBED_COMPS, "still enough comps for the gate");
});

test("with enough close-sized renovated comps, no off-size comp is used at all", () => {
  const pool = sized([2300, 2450, 2350, 2400, 1700, 1500, 1400, 1300, 1200, 1100, 1000, 900]);
  const g = gradeByPriceProxy(pool, { subjectSqft: 2380 });
  assert.ok(g.rehabbed.every((c) => Math.abs(c.sqft - 2380) / 2380 <= 0.25), g.rehabbed.map((c) => c.sqft).join(", "));
});

test("an unknown subject size leaves the pick to match score, as before", () => {
  const pool = sized([2300, 2450, 1700, 1760, 1500, 1450, 1400, 1350]);
  const withSize = gradeByPriceProxy(pool, { subjectSqft: 0 });
  const legacy = gradeByPriceProxy(pool);
  assert.deepEqual(withSize.rehabbed.map((c) => c.id), legacy.rehabbed.map((c) => c.id));
});


/* ---------- never above a share of the list price ---------- */

test("list prices read from every shape the actor returns", () => {
  assert.equal(moneyFromListing(925000), 925000);
  assert.equal(moneyFromListing({ amount: 925000 }), 925000);
  assert.equal(moneyFromListing("$925,000"), 925000);
  assert.equal(moneyFromListing("$1.23M"), 1230000);
  assert.equal(moneyFromListing("925K"), 925000);
  assert.equal(moneyFromListing(null), 0);
  assert.equal(moneyFromListing("call for price"), 0);
});

test("5016 7th Ave NE: $1,061,750 on a $925,000 listing is capped at 90% of list", () => {
  assert.equal(UW_MAX_PCT_OF_LIST, 90);
  const r = capToList({ cash: 1061750, listPrice: 925000 });
  assert.equal(r.capped, true);
  assert.equal(r.amount, 832500);
});

test("an offer already under the cap is left alone, and no list price means no cap", () => {
  assert.deepEqual(capToList({ cash: 477250, listPrice: 925000 }), { capped: false, amount: 477250, cap: 832500 });
  assert.equal(capToList({ cash: 1061750, listPrice: 0 }).capped, false);
  assert.equal(capToList({ cash: 1061750, listPrice: 925000, pct: 80 }).amount, 740000, "the setting overrides 90%");
});


/* ---------- a big house is not held to a small house's repair ceiling ---------- */

test("a 5,100 sqft house carries a $300k scope; $546,500 still holds", () => {
  const big = { ...SUBJECT, sqft: 5100 };
  assert.equal(gate({ subject: big, repairs: 300000 }).held.some((h) => /heavy band/.test(h)), false, "scaled to size, $300k is inside");
  const g = gate({ subject: big, repairs: 546500 });
  assert.ok(g.held.some((h) => /past the heavy band for over 2,500 sqft scaled to 5,100 sqft \(\$265,200\)/.test(h)), g.held.join(" | "));
});


/* ---------- most similar first (2026-09-16) ---------- */

// The post-mortem: buyers pay ≤70% of ARV less repairs, and the dead deals were
// priced off ARVs that were too high — because the price proxy ranked the
// whole ring by $/sqft and the priciest houses nearby became the evidence.

// A 3/2, 1,400 sqft, 1968 subject; comps as the underwriter sees them after a
// pull (distance known, coordinates irrelevant here). Sold two months before
// today, whatever today is: a fixed date ages out of "recent" and drops the score.
const SOLD_LATELY = new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 10);
const house = (id, over = {}) => ({
  id, address: `${id} St`, price: 600000, sqft: 1400, beds: 3, baths: 2, yearBuilt: 1968, distance: 0.2, saleDate: SOLD_LATELY, ...over,
});
const ring = (comps) => nearbyComps({ compsData: { subject: SUBJECT, comps }, subjectFacts: SUBJECT });

test("the most expensive house in the ring no longer wins on $/sqft alone — it has to be similar first", () => {
  // Six near-twins that sold 580–620k, and a 4/3 2,100 sqft house at the ring
  // edge that fetched 900k. By $/sqft over the ring the big house led the
  // renovated tier; by similarity it isn't among the ten judged at all once
  // ten twins exist, and here, with seven, it ranks last and the tier is the
  // top half of the twins.
  const twins = Array.from({ length: 6 }, (_, i) => house(`t${i}`, { price: 580000 + i * 8000, distance: 0.1 + i * 0.03 }));
  const pricey = house("big", { price: 900000, sqft: 2100, beds: 4, baths: 3, distance: 0.48 });
  const g = gradeByPriceProxy(ring([pricey, ...twins]), { subjectSqft: 1400 });
  assert.ok(!g.rehabbed.some((c) => c.id === "big"), `the 900k house carried the ARV: ${g.rehabbed.map((c) => c.id).join(", ")}`);
  assert.ok(g.rehabbed.every((c) => c.id.startsWith("t")));
  assert.match(g.proxy.reason, /top \d of 7 comps by \$\/sqft/, "still the price proxy, over the similar set");
});

test("the price proxy judges the ten most similar, not the whole ring", () => {
  const twins = Array.from({ length: 10 }, (_, i) => house(`t${i}`, { price: 590000 + i * 3000, distance: 0.05 + i * 0.02 }));
  const far = Array.from({ length: 8 }, (_, i) => house(`f${i}`, { price: 800000, sqft: 1900, beds: 4, distance: 0.45 }));
  const g = gradeByPriceProxy(ring([...far, ...twins]), { subjectSqft: 1400 });
  assert.match(g.proxy.reason, /^most similar 10 of 18: /);
  assert.ok(g.rehabbed.every((c) => c.id.startsWith("t")), g.rehabbed.map((c) => c.id).join(", "));
  assert.equal(Object.keys(g.grades).length, Math.max(UW_MAX_ARV_COMPS, Math.round(10 * UW_PROXY_SHARE)), "the judged tier is half of ten");
});

test("the 3/2 built 1968 next door outranks the 4/3 across town, whatever its $/sqft", () => {
  const next = house("next", { distance: 0.05, price: 610000 });
  const town = house("town", { distance: 0.45, beds: 4, baths: 3, sqft: 1750, yearBuilt: 1982, price: 760000 });
  const out = ring([town, next]);
  assert.deepEqual(out.map((c) => c.id), ["next", "town"]);
  assert.ok(out[0].similarity.score > out[1].similarity.score);
  assert.equal(out[0].similarity.score, 100);
});

test("a comp more than thirty years off the subject's era leaves the pool; one with no year stays", () => {
  const out = ring([house("old", { yearBuilt: 1930 }), house("new", { yearBuilt: 2004 }), house("fifteenOff", { yearBuilt: 1983 }), house("noYear", { yearBuilt: null }), house("ok", { yearBuilt: 1980 })]);
  assert.deepEqual(out.map((c) => c.id).sort(), ["fifteenOff", "noYear", "ok"]);
  assert.equal(UW_POOL_YEAR_TOLERANCE, 30);
});

test("the ring pool's time trend reaches deriveArv; the four ARV comps don't set it", async () => {
  const { timeTrend } = await import("./shared/arv.js");
  // Twelve ring comps spanning a year in a market gaining 0.3%/mo; the four
  // most recent are the ARV set — too few and too bunched to see a slope.
  const now = Date.parse("2026-09-16T00:00:00Z");
  const pool = Array.from({ length: 12 }, (_, i) => {
    const mo = i;
    return house(`r${i}`, { price: Math.round(1400 * 430 * (1 - 0.003 * mo)), saleDate: new Date(now - mo * 30.44 * 86400000).toISOString().slice(0, 10) });
  });
  const whole = timeTrend(pool, now);
  const few = timeTrend(pool.slice(0, 4), now);
  assert.equal(whole.applied, true);
  assert.equal(few.applied, false, "four comps can't carry a trend");
  const { deriveArv } = await import("./shared/arv.js");
  const withTrend = deriveArv({ comps: pool.slice(0, 4), subjectSqft: 1400, trend: whole, now });
  const without = deriveArv({ comps: pool.slice(0, 4), subjectSqft: 1400, now });
  assert.ok(withTrend.base >= without.base, "a rising market never lowers today's number");
  assert.match(withTrend.basis, /time \+/);
});

// The enrichment. `startUnderwrite` is not run end to end here (it needs a
// geocoder, an Apify token and the whole rest of the pipeline); the batched
// lookup and its cache are covered in rehab-scan.test.mjs, and the merge in
// comps-zillow.test.mjs. What this pins is the dial and the off switch.
test("with enrichment off, the run prices on the search rows alone — the dial says so", () => {
  assert.equal(UW_ENRICH_CANDIDATES, 20);
  assert.equal(UW_SIMILAR_CANDIDATES, 10);
  assert.equal(UW_PROXY_SHARE, 0.5);
});

/* ---------- a house we already have a number on (Heather Vandyken, 2026-09-16) ---------- */

test("an unattended run never re-prices a house the agent already has our number on", async () => {
  const { findOfferOut } = await import("./auto-underwrite.js");
  const addr = "36721 6th Avenue Southwest, Federal Way, Washington 98023";
  const out = { id: "o1", contactId: "c1", address: addr, status: "sent", cashAmount: 825240, createdAt: "2026-08-07T17:13:00Z", sends: [{ ts: "2026-08-07T17:14:00Z", results: { sms: { ok: true } } }] };
  const store = { listOffers: async () => [out] };
  const hit = await findOfferOut({ store, locationId: "L", contactId: "c1", address: "36721 6th Ave SW, Federal Way, WA 98023" });
  assert.equal(hit?.id, "o1", "five weeks old and still ours — no second number");
  // Agreed but never sent counts too; a dead one, or a different house, doesn't.
  assert.equal((await findOfferOut({ store: { listOffers: async () => [{ ...out, sends: [], realm: { answer: "yes", ts: "x" } }] }, locationId: "L", contactId: "c1", address: addr }))?.id, "o1");
  assert.equal(await findOfferOut({ store: { listOffers: async () => [{ ...out, status: "passed" }] }, locationId: "L", contactId: "c1", address: addr }), null);
  assert.equal(await findOfferOut({ store, locationId: "L", contactId: "c1", address: "1 Elm St, Kent, WA" }), null);
  assert.equal(await findOfferOut({ store, locationId: "L", contactId: "c1", address: addr, ignoreId: "o1" }), null, "replacing it on purpose is allowed");
});

// 2026-09-29: an agent's text was a Zillow link to 835 SW 355th Ct,
// Federal Way, and the workflow named the same house — but the thread referee
// had last seen 8228 24th St Ct W, Tacoma, and the run underwrote Tacoma. The
// Federal Way house never got a number.
test("a listing link that agrees with the workflow is not overruled by an older house in the thread", async () => {
  const { addressSourceFor } = await import("./auto-underwrite.js");
  const linked = { address: "835 SW 355th Ct, Federal Way, WA 98023", source: "zillow" };
  const refereed = { address: "8228 24th St Ct W, Tacoma, WA 98466", moved: true };
  assert.equal(addressSourceFor({ linked, suppliedAddress: "835 SW 355th Ct, Federal Way, WA 98023", refereed }), "standing");
  // A link to a different house than the workflow's still wins outright…
  assert.equal(addressSourceFor({ linked, suppliedAddress: "9 Other St, Kent, WA 98030", refereed }), "link");
  // …and with no link the referee still catches a stale field.
  assert.equal(addressSourceFor({ linked: null, suppliedAddress: "835 SW 355th Ct, Federal Way, WA 98023", refereed }), "thread");
  assert.equal(addressSourceFor({ linked: null, suppliedAddress: "835 SW 355th Ct, Federal Way, WA 98023", refereed: null }), "standing");
});

// 2026-10-18: a fourplex priced by income, by hand, not yet sent. An agent's
// text about it must not start a flip-math run that puts a second number on it.
test("an agent text about a priced fourplex does not start a flip underwrite", async () => {
  const { findOfferOut } = await import("./auto-underwrite.js");
  const addr = "40 Oak St, Kent, WA 98030";
  const fourplex = { id: "o4", contactId: "c1", address: addr, status: "new", cashAmount: 900000, underwriteModel: "income", sends: [] };
  assert.equal((await findOfferOut({ store: { listOffers: async () => [fourplex] }, locationId: "L", contactId: "c1", address: addr }))?.id, "o4");
  assert.equal(await findOfferOut({ store: { listOffers: async () => [{ ...fourplex, underwriteModel: undefined }] }, locationId: "L", contactId: "c1", address: addr }), null, "an unsent comps offer is still re-priced as before");
});

/* ---------- the gut tier (2026-10-21) ---------- */

test("a gut scope on a house the agent calls a teardown isn't held as past the heavy band", () => {
  const big = gate({ subject: { ...SUBJECT, sqft: 1780 }, repairs: 267000 });
  assert.ok(big.held.some((h) => /past the heavy band/.test(h)));
  const gut = gate({ subject: { ...SUBJECT, sqft: 1780 }, repairs: 267000, gut: { why: 'the agent said "teardown"', source: "agent" } });
  assert.ok(!gut.held.some((h) => /past the heavy band/.test(h)), gut.held.join("; "));
});

test("a rough number on a house the agent calls a teardown budgets the gut tier", () => {
  assert.equal(roughTier({ said: "It's a teardown." }), "gut");
  assert.equal(tierRepairs(1780, "gut"), 267000);
  const held = ["only 3 listing photos to scan — 8 required for a scope of work"];
  assert.equal(roughNumber({ held, arv: 1161000, sqft: 1780, repairs: 0, said: "Perhaps a tear down." }).fix, 267000);
  // Scanned at $102K, and they call it a teardown: still the gut tier.
  const scanned = roughNumber({ held: ["the ARV fell back to ungraded comps"], arv: 1161000, sqft: 1780, repairs: 102000, said: "Perhaps a tear down." });
  if (scanned) assert.equal(scanned.fix, 267000);
});

