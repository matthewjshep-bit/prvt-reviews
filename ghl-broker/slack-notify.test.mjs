// slack-notify.test.mjs — the app's news, told to Slack (slack-notify.js).
// The store is the JSON-file backend in a temp folder; Slack's Web API is a
// recorded stub on globalThis.fetch.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "slack-notify-test-"));
process.env.DATA_DIR = DIR;
delete process.env.DATABASE_URL;

const { store } = await import("./store.js");
const { runSlackEvents, runSlackEventsNow, runSlackPings, maybeRunSlackEvents, maybeRunSlack, reconcileSlack, reconcileSlackNow, testSlack, CURSOR_NAME, _resetSlack } = await import("./slack-notify.js");
const { recordEvent } = await import("./contact-record.js");
const { recordError } = await import("./app-errors.js");
await store.init();
const realFetch = globalThis.fetch;
test.after(async () => { globalThis.fetch = realFetch; await new Promise((r) => setTimeout(r, 120)); fs.rmSync(DIR, { recursive: true, force: true }); });

// Saturday 2026-10-24, 10:00am Pacific.
const T0 = Date.parse("2026-10-24T17:00:00Z");
const min = (n) => T0 + n * 60000;
const at = (n) => new Date(min(n)).toISOString();
const CH = { acquisitions: "C0ACQ00001", underwrites: "C0UW000001", dispositions: "C0DISPO001", needsMatt: "C0NEED0001", machine: "C0MACH0001", daily: "C0DAILY001" };
const ON = {
  slackBotToken: "xoxb-test-token",
  slack: { enabled: true, channels: CH, streams: { acquisitions: true, underwrites: true, dispositions: true, needsMatt: true, machine: true, daily: true }, mattUserId: "U012MATT34" },
};
const HOUSE = "1010 Bellevue Way NE, Bellevue, WA 98004";

// Slack's Web API: every call recorded; `fail` answers one method with an error.
function slack({ fail = null } = {}) {
  const calls = [];
  let n = 0;
  globalThis.fetch = async (url, init) => {
    const method = String(url).split("/api/")[1];
    const body = JSON.parse(init.body);
    calls.push({ method, body, auth: init.headers.authorization });
    if (fail && fail.method === method && (fail.times ?? 1) > 0) {
      fail.times = (fail.times ?? 1) - 1;
      if (fail.error === "rate_limited") return new Response("", { status: 429, headers: { "retry-after": "1" } });
      return Response.json({ ok: false, error: fail.error });
    }
    n++;
    return Response.json({ ok: true, ts: body.ts || `17000000${n}.0001`, channel: body.channel });
  };
  return { calls, of: (m) => calls.filter((c) => c.method === m) };
}
const said = (c) => [c.body.text, ...(c.body.blocks || []).flatMap((b) => [b.text?.text, ...(b.elements || []).map((e) => e.text)])].join("\n");
const ev = (loc, contactId, type, minute, extra = {}) => recordEvent({ store, locationId: loc, contactId, party: "agent", type, at: at(minute), source: "sweep", ...extra });

// The first run after Slack is switched on marks where it starts: a week of
// history must not land in the channels all at once.
test("switching Slack on posts nothing from before; what happens after it does", async () => {
  const LOC = "loc-start";
  await ev(LOC, "ann", "tier1_added", -30, { address: HOUSE });
  const s = slack();
  const first = await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(0) });
  assert.match(first.error, /started/);
  assert.equal(s.calls.length, 0);
  await ev(LOC, "bo", "tier1_added", 1, { address: "609 168th Ave NE, Bellevue, WA 98008" });
  const r = await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(2) });
  assert.equal(r.posted.length, 1);
  assert.equal(s.of("chat.postMessage")[0].body.channel, CH.acquisitions);
  assert.match(said(s.calls[0]), /609 168th Ave NE/);
  assert.equal(s.calls[0].auth, "Bearer xoxb-test-token");
});

test("a house's counter replies quietly in its Tier 1 thread; a replay posts nothing", async () => {
  const LOC = "loc-thread";
  const s = slack();
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(0) });
  await store.upsertContactProfile(LOC, "ann", { party: "agent", name: "Ann Lee" });
  await ev(LOC, "ann", "ghl_stage_moved", 1, { address: HOUSE, data: { from: "Tier 2", to: "Tier 1", why: "a house they raised" } });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(2) });
  const top = s.of("chat.postMessage")[0];
  // Matt, 2026-10-25: "the agent's full name not just Ann".
  assert.match(said(top), /Tier 1 flagged: 1010 Bellevue Way NE\*\n\*Agent:\* Ann Lee\n/);

  await ev(LOC, "ann", "offer_countered", 3, { address: HOUSE, data: { amount: 410000 } });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(4) });
  const reply = s.of("chat.postMessage")[1];
  assert.equal(reply.body.thread_ts, "170000001.0001");
  assert.equal(reply.body.reply_broadcast, undefined, "the channel shows Tier 1s, not the back-and-forth");
  assert.match(said(reply), /Counter on \*1010 Bellevue Way NE\*: \$410,000/);

  const again = await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(5) });
  assert.equal(again.posted.length, 0);
  assert.equal(s.calls.length, 2);
});

test("an underwrite is one message, edited when it lands; its result doesn't open a house in #acquisitions", async () => {
  const LOC = "loc-uw";
  const s = slack();
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(0) });
  await ev(LOC, "cy", "underwrite_started", 1, { address: HOUSE, dedupeKey: "underwrite_started:j1", data: { jobId: "j1" } });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(2) });
  await ev(LOC, "cy", "underwrite_held", 3, { address: HOUSE, dedupeKey: "underwrite_held:j1", data: { jobId: "j1", held: ["fewer than 8 photos"] } });
  const r = await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(4) });
  assert.equal(s.of("chat.postMessage").length, 1);
  const upd = s.of("chat.update")[0];
  assert.equal(upd.body.ts, "170000001.0001");
  assert.equal(upd.body.channel, CH.underwrites);
  assert.match(said(upd), /Underwrite held on \*1010 Bellevue Way NE\*\n• fewer than 8 photos/);
  assert.equal(r.skipped, 1, "the #acquisitions reply had no thread to go in");
});

test("a channel Slack refuses is a recorded failure, not a crash, and isn't retried every minute", async () => {
  const LOC = "loc-refused";
  const s = slack({ fail: { method: "chat.postMessage", error: "not_in_channel", times: 1 } });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(0) });
  await ev(LOC, "dee", "tier1_added", 1, { address: HOUSE });
  const r = await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(2) });
  assert.equal(r.failed.length, 1);
  assert.equal(r.failed[0].error, "slack chat.postMessage: not_in_channel");
  const errors = await store.listAppErrorsSince(LOC, at(-60));
  assert.ok(errors.some((e) => e.area === "slack"));
  const next = await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(3) });
  assert.equal(next.posted.length, 0);
  assert.equal(s.calls.length, 1);
});

test("Slack's rate limit gives the claim back: it posts on the next run", async () => {
  const LOC = "loc-429";
  const s = slack({ fail: { method: "chat.postMessage", error: "rate_limited", times: 1 } });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(0) });
  await ev(LOC, "eve", "tier1_added", 1, { address: HOUSE });
  const r = await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(2) });
  assert.match(r.error, /rate limited/);
  const next = await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(3) });
  assert.equal(next.posted.length, 1);
  assert.equal(s.calls.length, 2);
});

test("at most 30 posts a run; the rest go next run", async () => {
  const LOC = "loc-cap";
  const s = slack();
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(0) });
  for (let i = 0; i < 34; i++) await ev(LOC, `c${i}`, "tier1_added", 1, { address: `${100 + i} Main St, Kent, WA 98032` });
  const r = await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(2) });
  assert.equal(r.posted.length, 30);
  assert.equal(r.skipped, 4);
  const next = await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(3) });
  assert.equal(next.posted.length, 4);
  assert.equal(s.calls.length, 34);
});

test("a wave of buyer texts on one deal is one line in its #dispositions thread", async () => {
  const LOC = "loc-dispo";
  const s = slack();
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(0) });
  await ev(LOC, "seller-agent", "deal_promoted", 1, { address: HOUSE, offerId: "o1", data: { contractPrice: 386000, assignmentFee: 30000 } });
  for (const b of ["b1", "b2", "b3"]) await recordEvent({ store, locationId: LOC, contactId: b, party: "investor", type: "blast_sent", at: at(2), address: HOUSE, offerId: "o1", source: "blast", dedupeKey: `blast:${b}` });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(3) });
  const dispo = s.of("chat.postMessage").filter((c) => c.body.channel === CH.dispositions);
  assert.equal(dispo.length, 2);
  assert.match(said(dispo[0]), /New deal: \*1010 Bellevue Way NE\* — contract \$386,000, fee \$30,000/);
  assert.match(said(dispo[1]), /Deal sent to 3 buyers/);
  assert.equal(dispo[1].body.thread_ts, "170000001.0001", "the wave replies under the deal");
  assert.equal(s.of("chat.postMessage").filter((c) => c.body.channel === CH.acquisitions).length, 0, "a contract on a house never in Tier 1 opens nothing there");
});

test("Slack off, or no token: the minute loop calls nothing", async () => {
  _resetSlack();
  const s = slack();
  assert.equal(await maybeRunSlackEvents({ locationId: "loc-off", saved: { slack: { ...ON.slack, enabled: false }, slackBotToken: "xoxb-1" }, store, now: min(0) }), null);
  assert.equal(await maybeRunSlackEvents({ locationId: "loc-off", saved: { slack: ON.slack }, store, now: min(0) }), null);
  assert.equal(s.calls.length, 0);
  assert.equal(await store.getJobCursor("loc-off", CURSOR_NAME), null);
});

test("what only Matt can do posts to #needs-matt once, with an @-mention", async () => {
  const LOC = "loc-pings";
  const s = slack();
  const rows = [
    { id: "paper_to_sign:o1", kind: "paper_to_sign", contactId: "ann", offerId: "o1", title: "1010 Bellevue Way: paperwork to sign" },
    { id: "price_it:o3", kind: "price_it", contactId: "cy", offerId: "o3", title: "Price it: 609 168th Ave NE" },
  ];
  const deps = { pipelineFor: async () => ({ deskAll: { rows }, desk: { rows }, drafts: [] }) };
  const r = await runSlackPings({ store, locationId: LOC, saved: ON, deps, now: min(0) });
  const need = s.of("chat.postMessage").filter((c) => c.body.channel === CH.needsMatt);
  assert.equal(need.length, 1, "a house to price isn't a ping");
  assert.match(said(need[0]), /<@U012MATT34> 1010 Bellevue Way: paperwork to sign — in Offers → Needs you/);
  assert.equal(r.failed.length, 0);
  await runSlackPings({ store, locationId: LOC, saved: ON, deps, now: min(15) });
  assert.equal(s.of("chat.postMessage").filter((c) => c.body.channel === CH.needsMatt).length, 1);
});

test("the test button says hello in every channel that's set and says which didn't take", async () => {
  const s = slack({ fail: { method: "chat.postMessage", error: "channel_not_found", times: 1 } });
  const r = await testSlack({ saved: { slackBotToken: "xoxb-1", slack: { channels: { acquisitions: CH.acquisitions, daily: CH.daily } } } });
  assert.deepEqual(r.results.map((x) => [x.stream, x.ok, x.error || null]), [["acquisitions", false, "channel_not_found"], ["daily", true, null]]);
  assert.equal(s.calls.length, 2);
  assert.match((await testSlack({ saved: {} })).error, /token/);
});

// Matt, 2026-10-22: what only he can do lands in GHL's Needs Matt stage.
// #needs-matt hears the same list, in the same words, once per thing.
test("with the stage rule on, #needs-matt posts what landed in Needs Matt, once each", async () => {
  const LOC = "loc-needs";
  const s = slack();
  await store.setJobCursor(LOC, "needsMatt", { at: at(0), doc: { needs: {
    ann: { kind: "yes", rowKind: "approve_number", why: "They agreed on 1010 Bellevue Way at 410k: approve the number in Offers → Needs you, then the machine asks for the write-up", key: "needs_matt_noted:approve_number:o1", offerId: "o1" },
    cy: { kind: "price", rowKind: "price_it", why: "Price it on 609 168th Ave NE: the agent has waited 26 hours for our number", key: "needs_matt_noted:price_it:o3" },
  } } });
  const saved = { ...ON, ghlStages: { mode: "on" } };
  const deps = { pipelineFor: async () => { throw new Error("the stage's list is read, not the pipeline"); } };
  await runSlackPings({ store, locationId: LOC, saved, deps, now: min(0) });
  const need = s.of("chat.postMessage").filter((c) => c.body.channel === CH.needsMatt);
  assert.equal(need.length, 2);
  assert.match(said(need[0]), /:handshake: <@U012MATT34> They agreed on 1010 Bellevue Way at 410k/);
  assert.match(said(need[1]), /:moneybag: <@U012MATT34> Price it on 609 168th Ave NE/);
  await runSlackPings({ store, locationId: LOC, saved, deps, now: min(15) });
  assert.equal(s.of("chat.postMessage").filter((c) => c.body.channel === CH.needsMatt).length, 2);
});

test("a new kind of error goes to #machine once; Slack's own errors don't loop back into Slack", async () => {
  const LOC = "loc-machine";
  const s = slack();
  await recordError(store, { locationId: LOC, area: "underwrite", err: new Error("Apify actor timed out after 300s") });
  await recordError(store, { locationId: LOC, area: "slack", err: new Error("slack chat.postMessage: not_in_channel") });
  const now = Date.now();
  await runSlackPings({ store, locationId: LOC, saved: ON, deps: { pipelineFor: async () => ({ deskAll: { rows: [] }, drafts: [] }) }, now });
  const mach = s.of("chat.postMessage").filter((c) => c.body.channel === CH.machine);
  assert.equal(mach.length, 1);
  assert.match(said(mach[0]), /New error in \*underwrite\*\n_Apify actor timed out after 300s_/);
  await runSlackPings({ store, locationId: LOC, saved: ON, deps: { pipelineFor: async () => ({ deskAll: { rows: [] }, drafts: [] }) }, now: now + 60000 });
  assert.equal(s.of("chat.postMessage").filter((c) => c.body.channel === CH.machine).length, 1);
});

// Matt, 2026-10-25: #acquisitions is the Tier 1 list, not the conversation.
test("a counter or an offer on a house that never reached Tier 1 posts nothing in #acquisitions", async () => {
  const LOC = "loc-not-tier1";
  const s = slack();
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(0) });
  await ev(LOC, "fay", "house_mentioned", 1, { address: HOUSE, dedupeKey: "hm:fay" });
  await ev(LOC, "fay", "offer_sent", 2, { address: HOUSE, data: { amountText: "$300,000" } });
  await ev(LOC, "fay", "offer_countered", 3, { address: HOUSE, data: { amount: 340000 } });
  const r = await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(4) });
  assert.equal(s.calls.length, 0);
  assert.equal(r.skipped, 2);
});

test("a house moved back into Tier 1 isn't posted twice", async () => {
  const LOC = "loc-tier1-twice";
  const s = slack();
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(0) });
  await ev(LOC, "gus", "ghl_stage_moved", 1, { address: HOUSE, dedupeKey: "m1", data: { from: "Tier 2", to: "Tier 1" } });
  await ev(LOC, "gus", "ghl_stage_moved", 2, { address: HOUSE, dedupeKey: "m2", data: { from: "Tier 2", to: "Tier 1" } });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(3) });
  assert.equal(s.calls.length, 1);
});

test("a backfill posts the day's Tier 1 houses and their thread once; the minute loop doesn't post them again", async () => {
  const LOC = "loc-backfill";
  _resetSlack();
  const s = slack();
  // Switched on at 10:30; the morning happened before.
  await ev(LOC, "hal", "tier1_added", -120, { address: HOUSE });
  await ev(LOC, "hal", "offer_sent", -90, { address: HOUSE, data: { amountText: "$386,500" } });
  await ev(LOC, "ivy", "offer_countered", -60, { address: "609 168th Ave NE, Bellevue, WA 98008", data: { amount: 500000 } });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(30) });
  assert.equal(s.calls.length, 0, "switching on posts no history");

  const preview = await runSlackEventsNow({ store, locationId: LOC, saved: ON, now: min(31), dryRun: true, since: at(-180) });
  assert.deepEqual(preview.posted.map((p) => [p.kind, p.status, p.house]), [["tier1", "would post", "1010 Bellevue Way NE"], ["offer_sent", "would reply", "1010 Bellevue Way NE"]]);
  assert.equal(s.calls.length, 0, "a preview posts nothing");

  const r = await runSlackEventsNow({ store, locationId: LOC, saved: ON, now: min(32), since: at(-180) });
  assert.equal(r.posted.length, 2);
  const [top, reply] = s.of("chat.postMessage");
  assert.equal(reply.body.thread_ts, "170000001.0001");
  assert.match(said(top), /Tier 1 flagged: 1010 Bellevue Way NE/);

  const again = await runSlackEventsNow({ store, locationId: LOC, saved: ON, now: min(33), since: at(-180) });
  assert.equal(again.posted.length, 0);
  await maybeRunSlackEvents({ locationId: LOC, saved: ON, store, now: min(50) });
  assert.equal(s.calls.length, 2);
  // A new event on that house still threads under the backfilled post.
  await ev(LOC, "hal", "offer_countered", 51, { address: HOUSE, data: { amount: 410000 } });
  await maybeRunSlackEvents({ locationId: LOC, saved: ON, store, now: min(70) });
  assert.equal(s.of("chat.postMessage")[2].body.thread_ts, "170000001.0001");
});

// Matt, 2026-10-25: a new look for the Tier 1 post; the ones already in the
// channel are edited to it, not posted again.
test("a refresh re-renders the Tier 1 posts already in Slack, in place, once per house", async () => {
  const LOC = "loc-refresh";
  _resetSlack();
  const s = slack();
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(0) });
  await ev(LOC, "jo", "tier1_added", 1, { address: HOUSE });
  await ev(LOC, "jo", "ghl_stage_moved", 2, { address: HOUSE, dedupeKey: "jo-m", data: { from: "Tier 2", to: "Tier 1" } });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(3) });
  assert.equal(s.of("chat.postMessage").length, 1);
  const preview = await runSlackEventsNow({ store, locationId: LOC, saved: ON, now: min(4), dryRun: true, since: at(0), refresh: true });
  assert.deepEqual(preview.posted.map((p) => p.status), ["would refresh"]);
  const r = await runSlackEventsNow({ store, locationId: LOC, saved: ON, now: min(5), since: at(0), refresh: true });
  assert.deepEqual(r.posted.map((p) => p.status), ["refreshed"]);
  const upd = s.of("chat.update");
  assert.equal(upd.length, 1);
  assert.equal(upd[0].body.ts, "170000001.0001");
  assert.equal(upd[0].body.channel, CH.acquisitions);
  assert.equal(s.of("chat.postMessage").length, 1, "nothing posted again");
});

test("a Tier 1 agent the record has no name for is named from GHL", async () => {
  const LOC = "loc-name-from-ghl";
  const s = slack();
  const client = { calls: [], call: async (p) => { client.calls.push(p); return { contact: { id: "kim", firstName: "Kim", lastName: "Ortega" } }; } };
  await runSlackEvents({ store, locationId: LOC, client, saved: ON, now: min(0) });
  await ev(LOC, "kim", "tier1_added", 1, { address: HOUSE });
  await runSlackEvents({ store, locationId: LOC, client, saved: ON, now: min(2) });
  assert.match(said(s.of("chat.postMessage")[0]), /\*Agent:\* Kim Ortega\n/);
  assert.deepEqual(client.calls, ["/contacts/kim"]);
});

// Matt, 2026-10-25: Open in app opened GHL's Offers page, not the person —
// "is there no way that when we say open in app it launches to that specific item?"
test("on a post about a person, Open in app opens Offers on that person, even with the GHL link set", async () => {
  const LOC = "loc-app-link";
  const s = slack();
  const GHL_APP = "https://app.gohighlevel.com/v2/location/LOC1/custom-menu-link/7f7c8c1e-f2d4-4734-9848-136d7078252a";
  const saved = { ...ON, slack: { ...ON.slack, appLink: GHL_APP } };
  await runSlackEvents({ store, locationId: LOC, saved, now: min(0) });
  await ev(LOC, "lou", "tier1_added", 1, { address: HOUSE });
  await runSlackEvents({ store, locationId: LOC, saved, now: min(2) });
  const t = said(s.of("chat.postMessage")[0]);
  assert.ok(t.includes(`<https://app.shepflips.com/?view=history&contact=lou&location_id=${LOC}|Open in app>`), t);
  assert.ok(!t.includes(GHL_APP), "GHL's menu page can't open on one person");
  assert.match(t, /contacts\/detail\/lou\|Contact in GHL>/);
});

// Matt, 2026-10-25: Slack as a living record — each Tier 1 post wears its
// house's status, and it moves when the offer does.
test("a Tier 1 post wears its offer's status emoji and Status line, swapped as the offer moves", async () => {
  const LOC = "loc-status";
  const s = slack();
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(0) });
  const offer = await store.createOffer({ locationId: LOC, contactId: "max", address: HOUSE, status: "draft" });
  await ev(LOC, "max", "tier1_added", 1, { address: HOUSE, offerId: offer.id });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(2) });
  assert.equal(s.of("reactions.add").length, 0, "a draft wears nothing");

  await store.updateOffer(offer.id, { ...offer, status: "sent", cashAmount: 386500 });
  await ev(LOC, "max", "offer_sent", 3, { address: HOUSE, offerId: offer.id, data: { amountText: "$386,500" } });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(4) });
  assert.deepEqual(s.of("reactions.add").map((c) => [c.body.name, c.body.timestamp, c.body.channel]), [["outbox_tray", "170000001.0001", CH.acquisitions]]);
  const card = s.of("chat.update").at(-1);
  assert.equal(card.body.ts, "170000001.0001");
  assert.match(said(card), /Tier 1 flagged: 1010 Bellevue Way NE\*\n\*Status:\* :outbox_tray: Offer sent — \$386,500 \(/);

  const sent = await store.getOffer(offer.id);
  await store.updateOffer(offer.id, { ...sent, status: "we_passed", passReason: { code: "turnkey" } });
  await ev(LOC, "max", "offer_we_passed", 5, { address: HOUSE, offerId: offer.id });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(6) });
  assert.deepEqual(s.of("reactions.remove").map((c) => c.body.name), ["outbox_tray"]);
  assert.deepEqual(s.of("reactions.add").map((c) => c.body.name), ["outbox_tray", "x"]);
  assert.match(said(s.of("chat.update").at(-1)), /\*Status:\* :x: We passed — too turnkey/);

  // Nothing new: Slack isn't called again.
  const calls = s.calls.length;
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(7) });
  assert.equal(s.calls.length, calls);
});

test("without the reactions scope, the Status line still moves and the run says what to add", async () => {
  const LOC = "loc-status-scope";
  const s = slack({ fail: { method: "reactions.add", error: "missing_scope", times: 5 } });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(0) });
  const offer = await store.createOffer({ locationId: LOC, contactId: "ned", address: HOUSE, status: "sent", cashAmount: 300000 });
  await ev(LOC, "ned", "tier1_added", 1, { address: HOUSE, offerId: offer.id });
  const r = await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(2) });
  assert.match(r.statusError, /reactions:write/);
  assert.match(said(s.of("chat.update").at(-1)), /\*Status:\* :outbox_tray: Offer sent — \$300,000/);
  assert.equal(r.failed.length, 0);
});

test("a refresh puts the status on the Tier 1 posts made before statuses existed", async () => {
  const LOC = "loc-status-refresh";
  _resetSlack();
  const s = slack();
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(0) });
  const offer = await store.createOffer({ locationId: LOC, contactId: "ola", address: HOUSE, status: "countered" });
  await ev(LOC, "ola", "tier1_added", 1, { address: HOUSE, offerId: offer.id });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(2) });
  // As if posted before this change: the thread remembers only where it is.
  const cur = await store.getJobCursor(LOC, CURSOR_NAME);
  const threads = Object.fromEntries(Object.entries(cur.doc.threads).map(([k, v]) => [k, { ts: v.ts, channel: v.channel, at: v.at }]));
  await store.setJobCursor(LOC, CURSOR_NAME, { at: cur.at, doc: { ...cur.doc, threads } });
  const before = s.of("reactions.add").length;
  const r = await runSlackEventsNow({ store, locationId: LOC, saved: ON, now: min(3), since: at(0), refresh: true });
  assert.deepEqual(r.posted.map((p) => p.status), ["refreshed"]);
  assert.deepEqual(s.of("reactions.add").slice(before).map((c) => c.body.name), ["left_right_arrow"]);
  assert.match(said(s.of("chat.update").at(-1)), /\*Status:\* :left_right_arrow: They countered/);
});

// 3 Horizon Hill / 3 Horizon Hill Ln, 2026-10-25: two agents, one house, two
// spellings — it was two posts, and the post wore only its own agent's offer.
test("a second agent raising a house already in #acquisitions is one line in its thread, and the house wears the furthest-along offer", async () => {
  const LOC = "loc-two-agents";
  const s = slack();
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(0) });
  await store.upsertContactProfile(LOC, "pat", { party: "agent", name: "Pat Quinn" });
  await store.upsertContactProfile(LOC, "rae", { party: "agent", name: "Rae Soto" });
  const mine = await store.createOffer({ locationId: LOC, contactId: "pat", address: "3 Horizon Hill", status: "draft" });
  await ev(LOC, "pat", "tier1_added", 1, { address: "3 Horizon Hill", offerId: mine.id });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(2) });
  assert.equal(s.of("chat.postMessage").length, 1);

  const theirs = await store.createOffer({ locationId: LOC, contactId: "rae", address: "3 Horizon Hill Ln, Bellingham, WA 98229", status: "countered",
    hot: { at: at(3), by: "conversation", signal: "writing_up" } });
  await ev(LOC, "rae", "ghl_stage_moved", 3, { address: "3 Horizon Hill Ln, Bellingham, WA 98229", dedupeKey: "rae-t1", data: { from: "Tier 2", to: "Tier 1" } });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(4) });
  const posts = s.of("chat.postMessage");
  assert.equal(posts.length, 2);
  assert.equal(posts[1].body.thread_ts, "170000001.0001");
  assert.match(said(posts[1]), /also flagged by Rae Soto/);
  assert.deepEqual(s.of("reactions.add").map((c) => [c.body.name, c.body.timestamp]), [["fire", "170000001.0001"]]);
  assert.match(said(s.of("chat.update").at(-1)), /\*Status:\* :fire: Hot/);

  // Her next move on it doesn't say she flagged it again.
  await ev(LOC, "rae", "tier1_added", 5, { address: "3 Horizon Hill Ln, Bellingham, WA 98229", offerId: theirs.id });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(6) });
  assert.equal(s.of("chat.postMessage").length, 2);
});

test("a house thread made under the old key (the whole address) is still the one its replies go to", async () => {
  const LOC = "loc-legacy-key";
  const s = slack();
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(0) });
  await ev(LOC, "sam", "tier1_added", 1, { address: HOUSE });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(2) });
  const cur = await store.getJobCursor(LOC, CURSOR_NAME);
  const [[key, v]] = Object.entries(cur.doc.threads);
  const { addressKey } = await import("./shared/us-address.js");
  const legacy = `house:acquisitions:${addressKey(HOUSE)}`;
  assert.notEqual(key, legacy);
  await store.setJobCursor(LOC, CURSOR_NAME, { at: cur.at, doc: { ...cur.doc, threads: { [legacy]: { ts: v.ts, channel: v.channel, at: v.at } } } });
  await ev(LOC, "sam", "offer_countered", 3, { address: HOUSE, data: { amount: 400000 } });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(4) });
  assert.equal(s.of("chat.postMessage")[1].body.thread_ts, "170000001.0001");
});

// Matt, 2026-10-26: "some of my Slack conversations aren't getting tagged
// with the appropriate emojis … make sure they're reconciled with the
// application." A status that moved with no event the minute loop could tie
// to the house stayed wrong for good.
test("a house passed with no event the minute loop saw is put right by the reconcile on the next tick", async () => {
  const LOC = "loc-reconcile";
  _resetSlack();
  const s = slack();
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(0) });
  const offer = await store.createOffer({ locationId: LOC, contactId: "tia", address: HOUSE, status: "draft" });
  await ev(LOC, "tia", "tier1_added", 1, { address: HOUSE, offerId: offer.id });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(2) });
  // Passed in the app, and nothing the minute loop reads says so.
  await store.updateOffer(offer.id, { ...offer, status: "we_passed", passReason: { code: "turnkey" } });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(3) });
  assert.equal(s.of("reactions.add").length, 0, "the minute loop never heard");

  const preview = await reconcileSlack({ store, locationId: LOC, saved: ON, now: min(4) });
  assert.equal(preview.checked, 1);
  assert.deepEqual(preview.rows.map((r) => [r.house, r.shows.emoji, r.app.emoji, r.change]), [["1010 Bellevue Way NE", null, "x", true]]);
  assert.equal(s.of("reactions.add").length, 0, "a preview changes nothing");

  await maybeRunSlack({ locationId: LOC, saved: ON, store, now: min(15) });
  assert.deepEqual(s.of("reactions.add").map((c) => [c.body.name, c.body.timestamp]), [["x", "170000001.0001"]]);
  assert.match(said(s.of("chat.update").at(-1)), /\*Status:\* :x: We passed — too turnkey/);
  const after = await reconcileSlack({ store, locationId: LOC, saved: ON, now: min(16) });
  assert.equal(after.rows[0].change, false, "Slack and the app agree");
  const calls = s.calls.length;
  await maybeRunSlack({ locationId: LOC, saved: ON, store, now: min(30) });
  assert.equal(s.calls.length, calls, "nothing to fix, nothing sent");
});

test("a post that never stored its house is still reconciled by its key", async () => {
  const LOC = "loc-reconcile-key";
  _resetSlack();
  const s = slack();
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(0) });
  const offer = await store.createOffer({ locationId: LOC, contactId: "uma", address: HOUSE, status: "draft" });
  await ev(LOC, "uma", "tier1_added", 1, { address: HOUSE, offerId: offer.id });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(2) });
  const cur = await store.getJobCursor(LOC, CURSOR_NAME);
  const threads = Object.fromEntries(Object.entries(cur.doc.threads).map(([k, v]) => [k, { ts: v.ts, channel: v.channel, at: v.at }]));
  await store.setJobCursor(LOC, CURSOR_NAME, { at: cur.at, doc: { ...cur.doc, threads } });
  await store.updateOffer(offer.id, { ...offer, status: "sent", cashAmount: 410000 });
  const r = await reconcileSlackNow({ store, locationId: LOC, saved: ON, now: min(3), dryRun: false });
  assert.deepEqual(r.statuses.map((x) => x.status), ["sent"]);
  assert.deepEqual(s.of("reactions.add").map((c) => c.body.name), ["outbox_tray"]);
});

test("a forced reconcile puts the reaction and the Status line back even where they were remembered as right", async () => {
  const LOC = "loc-reconcile-force";
  _resetSlack();
  const s = slack();
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(0) });
  const offer = await store.createOffer({ locationId: LOC, contactId: "vic", address: HOUSE, status: "countered" });
  await ev(LOC, "vic", "tier1_added", 1, { address: HOUSE, offerId: offer.id });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(2) });
  assert.deepEqual(s.of("reactions.add").map((c) => c.body.name), ["left_right_arrow"]);
  const r = await reconcileSlackNow({ store, locationId: LOC, saved: ON, now: min(3), dryRun: false, force: true });
  assert.equal(r.statuses.length, 1);
  assert.deepEqual(s.of("reactions.add").map((c) => c.body.name), ["left_right_arrow", "left_right_arrow"]);
  assert.equal(s.of("reactions.remove").length, 0, "the same emoji isn't taken off");
});

// Soap Lake, 24735 Summit Landsberg Rd and four more, 2026-10-26: Tier 1 houses
// an agent raised in conversation, with no offer row. Passing one from the
// Tier 1 list writes tier1_passed, not an offer status; it never got its ❌.
test("a Tier 1 house with no offer, passed from the Tier 1 list, gets its ❌ within the minute, and loses it when added back", async () => {
  const LOC = "loc-tier1-pass";
  _resetSlack();
  const s = slack();
  const LAKE = "24735 Summit Landsberg Rd, Ravensdale, WA 98051";
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(0) });
  await ev(LOC, "wes", "ghl_stage_moved", 1, { address: LAKE, dedupeKey: "wes-t1", data: { from: "Tier 2", to: "Tier 1", why: "a house they raised" } });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(2) });
  assert.equal(s.of("chat.postMessage").length, 1);

  await ev(LOC, "wes", "tier1_passed", 3, { address: LAKE, dedupeKey: "wes-pass" });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(4) });
  assert.deepEqual(s.of("reactions.add").map((c) => c.body.name), ["x"]);
  assert.match(said(s.of("chat.update").at(-1)), /\*Status:\* :x: Passed from Tier 1/);

  // The Tier 1 list orders by when a row was written: a re-add comes after.
  await new Promise((r) => setTimeout(r, 5));
  await ev(LOC, "wes", "tier1_added", 5, { address: LAKE, dedupeKey: "wes-back" });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(6) });
  assert.deepEqual(s.of("reactions.remove").map((c) => c.body.name), ["x"]);
  assert.doesNotMatch(said(s.of("chat.update").at(-1)), /Status:/);
});

test("a raised house with no offer that the conversation closed shows ❌ with why", async () => {
  const LOC = "loc-raised-closed";
  _resetSlack();
  const s = slack();
  const H = "234 SW 208th St, Normandy Park, WA 98166";
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(0) });
  await ev(LOC, "xan", "house_mentioned", 1, { address: H, dedupeKey: "xan-hm", data: { note: "needs a full gut, roof and foundation" } });
  await ev(LOC, "xan", "ghl_stage_moved", 2, { address: H, dedupeKey: "xan-t1", data: { from: "Tier 2", to: "Tier 1", why: "a house they raised" } });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(3) });
  assert.equal(s.of("reactions.add").length, 0, "raised and open: still waiting on us");
  await ev(LOC, "xan", "house_closed", 4, { address: H, dedupeKey: "xan-closed", data: { why: "they sold it to someone else" } });
  const r = await reconcileSlackNow({ store, locationId: LOC, saved: ON, now: min(5), dryRun: false });
  assert.deepEqual(r.statuses.map((x) => x.status), ["passed"]);
  assert.deepEqual(s.of("reactions.add").map((c) => c.body.name), ["x"]);
  assert.match(said(s.of("chat.update").at(-1)), /\*Status:\* :x: They sold it to someone else/);
});

// SeaTac, 2026-10-26: the post's draft ("SeaTac", no street) was replaced by
// the agent's real house; the post read nothing.
test("a post whose draft was renamed or replaced reads the agent's one house in the app", async () => {
  const LOC = "loc-renamed";
  _resetSlack();
  const s = slack();
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(0) });
  const draft = await store.createOffer({ locationId: LOC, contactId: "yul", address: "Soap Lake", status: "draft" });
  await ev(LOC, "yul", "tier1_added", 1, { address: "Soap Lake", offerId: draft.id });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(2) });
  await store.deleteOffer(draft.id);
  await store.createOffer({ locationId: LOC, contactId: "yul", address: "412 Main Ave E, Soap Lake, WA 98851", status: "sent", cashAmount: 150000 });
  const preview = await reconcileSlack({ store, locationId: LOC, saved: ON, now: min(3) });
  assert.deepEqual(preview.rows.map((x) => [x.app.emoji, x.via]), [["outbox_tray", "the agent's one house"]]);
  await reconcileSlackNow({ store, locationId: LOC, saved: ON, now: min(4), dryRun: false });
  assert.deepEqual(s.of("reactions.add").map((c) => c.body.name), ["outbox_tray"]);
});

test("a numbered house never borrows the status of the agent's other house", async () => {
  const LOC = "loc-no-borrow";
  _resetSlack();
  const s = slack();
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(0) });
  await ev(LOC, "zed", "ghl_stage_moved", 1, { address: "900 Pine St, Kent, WA 98032", dedupeKey: "zed-t1", data: { from: "Tier 2", to: "Tier 1" } });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(2) });
  await store.createOffer({ locationId: LOC, contactId: "zed", address: "77 Oak Ave, Kent, WA 98032", status: "sent", cashAmount: 200000 });
  const r = await reconcileSlack({ store, locationId: LOC, saved: ON, now: min(3) });
  assert.deepEqual(r.rows.map((x) => [x.app.emoji, x.change]), [[null, false]]);
  assert.equal(s.of("reactions.add").length, 0);
});

// 2026-11-09 audit: houses passed on the 72-hour clock with nothing in the
// morning post saying which were about to go. Streets only, never a name.
// 2026-11-10: the clock counts working days, and never passes a house the
// engine priced at grade A or B, so neither is in the line; a grade-C house
// passes and is listed with the engine's number.
const MON_7AM = Date.parse("2026-10-26T14:05:00Z"); // Monday 7:05am Pacific
const landedAt = (iso) => new Date(Date.parse(iso)).toISOString();
test("the morning post names the houses that pass today unless Matt prices them, never one the engine priced at grade A or B or one that waited over the weekend", async () => {
  const LOC = "loc-morning-passes";
  const { postMorning } = await import("./slack-notify.js");
  const { houseKey } = await import("./shared/current-offer.js");
  const s = slack();
  const lark = await store.createOffer({ locationId: LOC, contactId: "rory", address: "88 Larkspur Ln, Tacoma, WA 98404", status: "draft" });
  const quarry = await store.createOffer({ locationId: LOC, contactId: "nell", address: "14 Quarry Rd, Kent, WA 98030", status: "draft" });
  const later = await store.createOffer({ locationId: LOC, contactId: "ike", address: "9 Bramble Ct, Auburn, WA 98002", status: "draft" });
  const thistle = await store.createOffer({ locationId: LOC, contactId: "pia", address: "5 Thistle Ln, Kent, WA 98030", status: "draft" });
  await store.upsertHousePricing(LOC, houseKey(lark.address), { address: lark.address, v2: { grade: "B", open: 412000, walkAway: 430000 } });
  await store.upsertHousePricing(LOC, houseKey(thistle.address), { address: thistle.address, v2: { grade: "C", open: 151000, walkAway: 166000 } });
  await store.setJobCursor(LOC, "needsMatt", { at: at(0), doc: { needs: {
    rory: { kind: "price", offerId: lark.id, landedAt: landedAt("2026-10-20T17:00:00Z") },  // a week on, but the engine priced it
    nell: { kind: "price", offerId: quarry.id, landedAt: landedAt("2026-10-21T19:00:00Z") }, // Wednesday noon: passes Monday noon
    ike: { kind: "price", offerId: later.id, landedAt: landedAt("2026-10-23T19:00:00Z") },   // Friday noon: the weekend doesn't count
    pia: { kind: "price", offerId: thistle.id, landedAt: landedAt("2026-10-21T20:00:00Z") }, // grade C: passes like an unpriced house
    zoe: { kind: "yes", offerId: null, landedAt: landedAt("2026-10-19T17:00:00Z") },
  } } });
  const r = await postMorning({ store, locationId: LOC, saved: { ...ON, ghlStages: { mode: "on" } }, now: MON_7AM });
  assert.deepEqual(r.counts.passesToday, { count: 2, houses: [{ street: "14 Quarry Rd" }, { street: "5 Thistle Ln", engine: 151000, grade: "C" }] });
  const text = said(s.of("chat.postMessage").at(-1));
  assert.match(text, /Passes today unless you price it \(three working days, no grade-A or -B engine number\): \*2\* — 14 Quarry Rd, 5 Thistle Ln \(engine \$151,000, grade C\)/);
  assert.doesNotMatch(text, /Larkspur|Bramble|rory|nell/);
});

// The line is only true when the runner will do it: it passes nothing while
// ghlStages is off (its cursor stays behind), and it re-reads the house
// before a pass, so a house priced since its last read stays.
test("the morning post doesn't say a house passes today when the runner is off or Matt priced it overnight", async () => {
  const LOC = "loc-morning-passes-off";
  const { postMorning } = await import("./slack-notify.js");
  slack();
  const lark = await store.createOffer({ locationId: LOC, contactId: "rory", address: "88 Larkspur Ln, Tacoma, WA 98404", status: "draft" });
  const quarry = await store.createOffer({ locationId: LOC, contactId: "nell", address: "14 Quarry Rd, Kent, WA 98030", status: "draft" });
  await store.setJobCursor(LOC, "needsMatt", { at: at(0), doc: { needs: {
    rory: { kind: "price", offerId: lark.id, landedAt: landedAt("2026-10-21T19:00:00Z") },
    nell: { kind: "price", offerId: quarry.id, landedAt: landedAt("2026-10-21T20:00:00Z") },
  } } });
  const off = await postMorning({ store, locationId: LOC, saved: ON, now: MON_7AM });
  assert.equal(off.counts.passesToday, undefined, "ghlStages off: nothing passes");
  await store.updateOffer(quarry.id, { ...quarry, status: "sent", cashAmount: 301000, sends: [{ ts: at(-30), channels: ["sms"], results: { sms: { ok: true } } }] });
  const on = await postMorning({ store, locationId: LOC, saved: { ...ON, ghlStages: { mode: "on" } }, now: MON_7AM });
  assert.deepEqual(on.counts.passesToday, { count: 1, houses: [{ street: "88 Larkspur Ln" }] });
  await store.updateOffer(lark.id, { ...lark, status: "draft", cashAmount: 288000, floatSentAt: at(-10) });
  const none = await postMorning({ store, locationId: LOC, saved: { ...ON, ghlStages: { mode: "on" } }, now: MON_7AM });
  assert.equal(none.counts.passesToday, undefined, "a float that left keeps it");
});

// 2026-11-09: a call we owe (a promised call, a booked one nobody made) is
// counted in the morning post, off the same rows the GHL calls go from.
test("the morning post counts the calls we owe from Today's read", async () => {
  const LOC = "loc-morning-calls";
  _resetSlack();
  const s = slack();
  const shownActions = [
    { id: "call_owed:booked:pat:x", kind: "call_owed", contactId: "pat", section: "call" },
    { id: "call_owed:pat:y", kind: "call_owed", contactId: "pat", section: "call" },
    { id: "call_owed:lou:z", kind: "call_owed", contactId: "lou", section: "call" },
    { id: "price_it:o1", kind: "price_it", contactId: "max" },
  ];
  const pipelineFor = async () => ({ shownActions, shownCalls: [], drafts: [] });
  const saved = { ...ON, slack: { ...ON.slack, streams: { daily: true } } };
  // 7:05am Pacific on a Monday: the morning post's hour.
  const r = await maybeRunSlack({ locationId: LOC, saved, store, deps: { pipelineFor }, now: Date.parse("2026-10-26T14:05:00Z") });
  assert.equal(r.morning?.counts?.callsOwed, 2, "two people, counted once each");
  const post = s.of("chat.postMessage").find((c) => c.body.channel === CH.daily && /Yesterday/.test(said(c)));
  assert.ok(post, "the morning post went");
  assert.match(said(post), /Calls we owe: \*2\*/);
  assert.doesNotMatch(said(post), /pat|lou/);
});

/* ---------- quiet failures (2026-11-09 audit) ---------- */

const { postMorning, postEvening } = await import("./slack-notify.js");
const { CURSOR_NAME: AUDIT_CURSOR } = await import("./conversation-audit.js");
const { SPEND_CURSOR, SPEND_LOCATION } = await import("./ai-spend.js");
const machinePosts = (s) => s.of("chat.postMessage").filter((c) => c.body.channel === CH.machine);
const noPipeline = { pipelineFor: async () => ({ deskAll: { rows: [] }, drafts: [] }) };

// #machine used to skip any error first seen more than a day ago, so one that
// came back after a quiet spell was never told again.
test("an error that comes back after three quiet days posts again", async () => {
  const LOC = "loc-reopen";
  const DAY = 86400000;
  const s = slack();
  const t0 = T0 - 6 * DAY;
  await recordError(store, { locationId: LOC, area: "gmail", err: new Error("gmail token refresh: HTTP 401"), now: t0 });
  await runSlackPings({ store, locationId: LOC, saved: ON, deps: noPipeline, now: t0 + 60000 });
  assert.equal(machinePosts(s).length, 1);
  assert.match(said(machinePosts(s)[0]), /New error in \*gmail\*/);
  // A day later it is still the same spell: nothing.
  await recordError(store, { locationId: LOC, area: "gmail", err: new Error("gmail token refresh: HTTP 401"), now: t0 + DAY });
  await runSlackPings({ store, locationId: LOC, saved: ON, deps: noPipeline, now: t0 + DAY + 60000 });
  assert.equal(machinePosts(s).length, 1);
  // Four quiet days, then back: told again, once.
  await recordError(store, { locationId: LOC, area: "gmail", err: new Error("gmail token refresh: HTTP 401"), now: T0 });
  await runSlackPings({ store, locationId: LOC, saved: ON, deps: noPipeline, now: T0 + 60000 });
  assert.equal(machinePosts(s).length, 2);
  assert.match(said(machinePosts(s)[1]), /Error back in \*gmail\*/);
  await runSlackPings({ store, locationId: LOC, saved: ON, deps: noPipeline, now: T0 + 120000 });
  assert.equal(machinePosts(s).length, 2);
});

test("a switched-on job that stopped running posts to #machine once; switched off, it never does", async () => {
  const LOC = "loc-late";
  const s = slack();
  // T0 is 10am Pacific; the Needs Matt runner last finished at 8am.
  await store.setJobCursor(LOC, "needsMatt", { at: new Date(T0 - 2 * 3600000).toISOString(), doc: { last: { finishedAt: new Date(T0 - 2 * 3600000).toISOString() } } });
  await runSlackPings({ store, locationId: LOC, saved: ON, deps: noPipeline, now: T0 });
  assert.equal(machinePosts(s).length, 0, "ghlStages off: the runner is switched off, so it isn't late");
  const STAGES = { ...ON, ghlStages: { mode: "on" } };
  await runSlackPings({ store, locationId: LOC, saved: STAGES, deps: noPipeline, now: T0 });
  assert.equal(machinePosts(s).length, 1);
  assert.match(said(machinePosts(s)[0]), /Needs Matt list\* hasn't run in 2h/);
  await runSlackPings({ store, locationId: LOC, saved: STAGES, deps: noPipeline, now: T0 + 15 * 60000 });
  assert.equal(machinePosts(s).length, 1, "once per stall");
});

test("a tick job that keeps failing posts once a day, not every fifteen minutes", async () => {
  const LOC = "loc-tick-fail";
  const s = slack();
  for (let i = 0; i < 3; i++) {
    const t = T0 + i * 15 * 60000;
    await store.setJobCursor(LOC, "cardSync", { at: new Date(t).toISOString(), doc: { last: { finishedAt: new Date(t).toISOString(), error: "GHL 401: not authorized" } } });
    await runSlackPings({ store, locationId: LOC, saved: ON, deps: noPipeline, now: t + 60000 });
  }
  assert.equal(machinePosts(s).length, 1);
  assert.match(said(machinePosts(s)[0]), /Card sync\* failed its last run/);
});

// A 15-minute job whose last run failed and then stopped running (its hours
// ended, or it was switched off) kept the same failed run on its cursor, and a
// claim keyed on today's date told that one run again every day.
test("a tick job's one failed run is told once, not again every day after", async () => {
  const LOC = "loc-tick-fail-stale";
  const s = slack();
  const DAY = 86400000;
  // The Needs Matt runner failed at 8:45pm Pacific and hasn't run since.
  const failedAt = Date.parse("2026-10-25T03:45:00Z");
  await store.setJobCursor(LOC, "needsMatt", { at: new Date(failedAt).toISOString(), doc: { last: { finishedAt: new Date(failedAt).toISOString(), error: "GHL 401: not authorized" } } });
  await runSlackPings({ store, locationId: LOC, saved: ON, deps: noPipeline, now: failedAt + 60000 });
  assert.equal(machinePosts(s).length, 1);
  for (const later of [failedAt + 4 * 3600000, failedAt + DAY, failedAt + 3 * DAY]) {
    await runSlackPings({ store, locationId: LOC, saved: ON, deps: noPipeline, now: later });
  }
  assert.equal(machinePosts(s).length, 1, "the same failed run, told once");
});

test("the evening post carries last night's leak count and the houses passed unpriced", async () => {
  const LOC = "loc-evening-leaks";
  const s = slack();
  const now = Date.parse("2026-11-10T03:05:00Z");   // 7:05pm Pacific
  await store.setJobCursor(LOC, AUDIT_CURSOR, { at: "2026-11-09T03:00:00Z", doc: { lastDaily: "2026-11-09T03:00:00Z", last: { status: "done", finishedAt: "2026-11-09T03:30:00Z", leaks: { total: 5, offersNothing: 4, offersMissed: 1, deals: 0 } } } });
  await store.createOffer({ locationId: LOC, contactId: "ivo", address: "4410 Larkspur Ln, Renton, WA 98056", status: "we_passed", passReason: { code: "quiet", at: "2026-11-09T22:00:00Z", by: "needs-matt" } });
  await store.createOffer({ locationId: LOC, contactId: "uma", address: "88 Quarry Rd, Kent, WA 98032", status: "we_passed", passReason: { code: "price", at: "2026-11-09T22:00:00Z", by: "matt" } });
  await postEvening({ store, locationId: LOC, saved: ON, now });
  const t = said(s.of("chat.postMessage").find((c) => c.body.channel === CH.daily));
  assert.match(t, /Leaks last night: \*5\* \(4 offers with nothing coming, 1 missed clock\)/);
  assert.match(t, /Passed unpriced today: \*1\* — 4410 Larkspur Ln/);
  assert.doesNotMatch(t, /Quarry/);
});

test("the morning post says what yesterday's AI cost", async () => {
  const LOC = "loc-morning-spend";
  const s = slack();
  const now = Date.parse("2026-11-09T15:05:00Z");
  const prev = await store.getJobCursor(SPEND_LOCATION, SPEND_CURSOR);
  await store.setJobCursor(SPEND_LOCATION, SPEND_CURSOR, { doc: { days: { "2026-11-08": { draft: { calls: 12, input: 1, output: 1, usd: 3.2 } } } } });
  try {
    await postMorning({ store, locationId: LOC, saved: ON, now });
  } finally {
    await store.setJobCursor(SPEND_LOCATION, SPEND_CURSOR, prev || { doc: {} });
  }
  assert.match(said(s.of("chat.postMessage").find((c) => c.body.channel === CH.daily)), /AI spend Nov 8: \*\$3\.20\* over 12 calls \(draft \$3\.20\)/);
});

// Matt, 2026-11-10: when someone asks for a call (or a walkthrough, or names
// a time) the bot books and promises nothing, and Matt gets one ping in
// #needs-matt. A replay of the same event posts nothing more.
test("an agent who asks for a call is one ping in Needs Matt, with their first name and the time, never their number or words", async () => {
  const LOC = "loc-call-wanted";
  const s = slack();
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(0) });
  await store.upsertContactProfile(LOC, "cw1", { party: "agent", name: "Tamsin Vole", phone: "+14255550187", email: "tamsin@example.com" });
  await ev(LOC, "cw1", "call_wanted", 1, { address: "77 Quillon Ct, Renton, WA 98055", source: "conversation", data: { intent: "wants_call", wants: "call", when: "Thursday at 2" } });
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(2) });
  const posts = s.of("chat.postMessage");
  assert.equal(posts.length, 1);
  assert.equal(posts[0].body.channel, CH.needsMatt);
  assert.equal(posts[0].body.thread_ts, undefined, "a post of its own");
  const t = said(posts[0]);
  assert.match(t, /<@U012MATT34> Tamsin wants a call about \*77 Quillon Ct\*\. They named Thursday at 2\./);
  assert.doesNotMatch(t, /Vole|555|example\.com/);
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(3) });
  assert.equal(s.of("chat.postMessage").length, 1, "told once");
});

/* ---------- the jobs that bring in business (2026-11-23 audit, AH-5) ---------- */

// Tuesday 2026-11-17 in Pacific time.
const TUE = (hh, mm = 0) => Date.parse(`2026-11-17T${String(hh + 8).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00Z`);
const SWEEP_ON = { ...ON, rentcastApiKey: "rc-test", outreachAutopilot: { enabled: true, hour: 9 } };

test("a switched-on outreach sweep that hasn't run by 1pm is reported late", async () => {
  const LOC = "loc-outreach-missed";
  const s = slack();
  // Monday's run finished; on Tuesday the tick missed the 9am start.
  const monday = new Date(TUE(9) - 86400000).toISOString();
  await store.setJobCursor(LOC, "outreach", { at: monday, doc: { lastDaily: monday, tries: 1, last: { status: "done", finishedAt: monday } } });
  await runSlackPings({ store, locationId: LOC, saved: SWEEP_ON, deps: noPipeline, now: TUE(12, 30) });
  assert.equal(machinePosts(s).length, 0, "before 1pm it may still run");
  await runSlackPings({ store, locationId: LOC, saved: ON, deps: noPipeline, now: TUE(13, 15) });
  assert.equal(machinePosts(s).length, 0, "switched off, never");
  await runSlackPings({ store, locationId: LOC, saved: SWEEP_ON, deps: noPipeline, now: TUE(13, 15) });
  assert.equal(machinePosts(s).length, 1);
  assert.match(said(machinePosts(s)[0]), /<@U012MATT34> Agent sweep: no finished run by 1pm today.*the day's run never started/);
  await runSlackPings({ store, locationId: LOC, saved: SWEEP_ON, deps: noPipeline, now: TUE(14) });
  assert.equal(machinePosts(s).length, 1, "once a day");
});

test("an outreach sweep that finished its run today is never reported as missed", async () => {
  const LOC = "loc-outreach-ran";
  const s = slack();
  const ran = new Date(TUE(9, 30)).toISOString();
  await store.setJobCursor(LOC, "outreach", { at: new Date(TUE(9)).toISOString(), doc: { lastDaily: new Date(TUE(9)).toISOString(), tries: 1, last: { status: "done", finishedAt: ran } } });
  await runSlackPings({ store, locationId: LOC, saved: SWEEP_ON, deps: noPipeline, now: TUE(13, 15) });
  assert.equal(machinePosts(s).length, 0);
});

test("a lot finder run that fails is told in #machine", async (t) => {
  const LOC = "loc-lot-fail";
  const s = slack();
  const { startLotFinder } = await import("./lot-finder.js");
  const LOTS = { ...ON, lotFinder: { enabled: true, pockets: [{ id: "p1", name: "Test pocket", lat: 47.6, lng: -122.2 }] } };
  // The owners' read throws, as a provider refusing the key would.
  const failing = Object.create(store);
  failing.listLotOwners = async () => { throw new Error("property search: HTTP 401 invalid api key"); };
  // The error is kept at the clock's time: Tuesday morning, as in production.
  t.mock.timers.enable({ apis: ["Date"], now: TUE(10) });
  const job = startLotFinder({ locationId: LOC, saved: LOTS, store: failing, now: TUE(10), trigger: "daily" });
  await job.done;
  t.mock.timers.reset();
  assert.equal(job.status, "error");
  const errs = await store.listAppErrorsSince(LOC, new Date(TUE(10) - 3600000).toISOString(), { limit: 10 });
  assert.ok(errs.some((e) => e.area === "lot-finder"), "kept as an error, not only on the cursor");
  await runSlackPings({ store, locationId: LOC, saved: LOTS, deps: noPipeline, now: TUE(10, 5) });
  const posts = machinePosts(s).map(said);
  assert.ok(posts.some((t) => /Lot finder\* failed its last run/.test(t)), posts.join("\n"));
  assert.ok(posts.every((t) => /<@U012MATT34>/.test(t)), "a revenue lane on a rejected key: @Matt");
});

/* ---------- failures that stop the business @Matt (2026-11-23 audit, AH-6) ---------- */

test("a rejected key in the underwriter is told to Matt by name every day it lasts, never with a contact", async () => {
  const LOC = "loc-stopper-err";
  const s = slack();
  const DAY = 86400000;
  await recordError(store, { locationId: LOC, area: "underwrite", err: new Error("Zillow comps lookup failed (Apify 401)"), context: { contactId: "c-77" }, now: TUE(9) });
  await runSlackPings({ store, locationId: LOC, saved: ON, deps: noPipeline, now: TUE(9, 5) });
  assert.equal(machinePosts(s).length, 1);
  assert.match(said(machinePosts(s)[0]), /<@U012MATT34> New error in \*underwrite\*/);
  await recordError(store, { locationId: LOC, area: "underwrite", err: new Error("Zillow comps lookup failed (Apify 401)"), now: TUE(11) });
  await runSlackPings({ store, locationId: LOC, saved: ON, deps: noPipeline, now: TUE(11, 5) });
  assert.equal(machinePosts(s).length, 1, "once a day");
  await recordError(store, { locationId: LOC, area: "underwrite", err: new Error("Zillow comps lookup failed (Apify 401)"), now: TUE(9) + DAY });
  await runSlackPings({ store, locationId: LOC, saved: ON, deps: noPipeline, now: TUE(9, 5) + DAY });
  assert.equal(machinePosts(s).length, 2, "the next day it's said again");
  assert.match(said(machinePosts(s)[1]), /<@U012MATT34> Still failing in \*underwrite\*/);
  assert.doesNotMatch(machinePosts(s).map(said).join("\n"), /c-77/);
  // The strip's list (routes/dashboard.js /machine) carries it too.
  const trouble = await store.getJobCursor(LOC, "machineTrouble");
  assert.equal(trouble.doc.stoppers.length, 1);
  assert.match(trouble.doc.stoppers[0].text, /Errors in underwrite: Zillow comps lookup failed \(Apify 401\)/);
});

test("a switched-on revenue job that failed twice today @mentions Matt; a switched-off one doesn't", async () => {
  const LOC = "loc-stopper-job";
  const s = slack();
  const at = new Date(TUE(10)).toISOString();
  await store.setJobCursor(LOC, "followUp", { at, doc: { lastDaily: at, tries: 2, failed: true, error: "GHL timed out", last: { finishedAt: at, status: "error", error: "GHL timed out" } } });
  await runSlackPings({ store, locationId: LOC, saved: ON, deps: noPipeline, now: TUE(10, 5) });
  assert.equal(machinePosts(s).length, 1);
  assert.doesNotMatch(said(machinePosts(s)[0]), /<@U012MATT34>/, "the follow-up sweep is off: told, not a stopper");
  const LIVE = { ...ON, aiApiKey: "sk-test", conversationAi: { enabled: true, parties: { agent: { followUp: { enabled: true, ladders: { outreach_nudge: { enabled: true, steps: [2] } } } } } } };
  const LOC2 = "loc-stopper-job-on";
  await store.setJobCursor(LOC2, "followUp", { at, doc: { lastDaily: at, tries: 2, failed: true, error: "GHL timed out", last: { finishedAt: at, status: "error", error: "GHL timed out" } } });
  await runSlackPings({ store, locationId: LOC2, saved: LIVE, deps: noPipeline, now: TUE(10, 5) });
  assert.equal(machinePosts(s).length, 2);
  assert.match(said(machinePosts(s)[1]), /<@U012MATT34> \*Follow-up sweep\* failed its last run \(try 2\)/);
});

// AH-1: a rejected paid key is an @Matt line the first day and every day it lasts.
test("a rejected Apify key is told to Matt in #machine every day until it's fixed", async () => {
  const LOC = "loc-key-line";
  const s = slack();
  const DAY = 86400000;
  const since = new Date(TUE(7)).toISOString();
  const KEYS = { ...ON, keyHealth: { enabled: true } };
  await store.setJobCursor(LOC, "keyHealth", { at: since, doc: { keys: { apify: { ok: false, status: 401, failingSince: since, checkedAt: since } } } });
  await runSlackPings({ store, locationId: LOC, saved: KEYS, deps: noPipeline, now: TUE(7, 15) });
  await runSlackPings({ store, locationId: LOC, saved: KEYS, deps: noPipeline, now: TUE(9) });
  assert.equal(machinePosts(s).length, 1);
  assert.match(said(machinePosts(s)[0]), /<@U012MATT34> Zillow comps key \(Apify\) rejected since today \(HTTP 401\)/);
  const nextRead = new Date(TUE(7, 10) + DAY).toISOString();
  await store.setJobCursor(LOC, "keyHealth", { at: nextRead, doc: { keys: { apify: { ok: false, status: 401, failingSince: since, checkedAt: nextRead } } } });
  await runSlackPings({ store, locationId: LOC, saved: KEYS, deps: noPipeline, now: TUE(7, 15) + DAY });
  assert.equal(machinePosts(s).length, 2);
  assert.match(said(machinePosts(s)[1]), /rejected since Tue/);
  const fixedRead = new Date(TUE(7, 10) + 2 * DAY).toISOString();
  await store.setJobCursor(LOC, "keyHealth", { at: fixedRead, doc: { keys: { apify: { ok: true, checkedAt: fixedRead } } } });
  await runSlackPings({ store, locationId: LOC, saved: KEYS, deps: noPipeline, now: TUE(7, 15) + 2 * DAY });
  assert.equal(machinePosts(s).length, 2, "fixed: quiet");
});

// Review, 2026-11-23: the key lines read the cursor whatever the switch and
// however old the read, so a key rejected before the check was switched off
// (or stopped) was @Matt every day for good, even once fixed.
test("a rejected key the check no longer reads is not told again", async () => {
  const LOC = "loc-key-line-off";
  const s = slack();
  const DAY = 86400000;
  const at = new Date(TUE(7)).toISOString();
  await store.setJobCursor(LOC, "keyHealth", { at, doc: { keys: { apify: { ok: false, status: 401, failingSince: at, checkedAt: at } } } });
  await runSlackPings({ store, locationId: LOC, saved: ON, deps: noPipeline, now: TUE(8) });
  assert.equal(machinePosts(s).length, 0, "the check is switched off");
  await runSlackPings({ store, locationId: LOC, saved: { ...ON, keyHealth: { enabled: true } }, deps: noPipeline, now: TUE(8) + 2 * DAY });
  const posts = machinePosts(s).map(said);
  assert.ok(posts.every((t) => !/rejected/.test(t)), "its last read is two days old: nothing is known about the key");
  assert.ok(posts.some((t) => /Key check\* hasn't run/.test(t)), "the check itself stopping is what's told");
});

// Review, 2026-11-23: a stopper error was read from the last 24 hours and
// claimed per day, so one that happened once yesterday afternoon was posted
// again just after midnight as "Still failing", and stoppers pinged overnight.
test("a rejected key that failed once yesterday isn't told again after midnight, and an overnight one waits for 7am", async () => {
  const LOC = "loc-stopper-yesterday";
  const s = slack();
  await recordError(store, { locationId: LOC, area: "underwrite", err: new Error("Zillow comps lookup failed (Apify 401)"), now: TUE(15) });
  await runSlackPings({ store, locationId: LOC, saved: ON, deps: noPipeline, now: TUE(15, 5) });
  assert.equal(machinePosts(s).length, 1);
  await runSlackPings({ store, locationId: LOC, saved: ON, deps: noPipeline, now: TUE(15) + 9 * 3600000 + 20 * 60000 });
  assert.equal(machinePosts(s).length, 1, "it never came back today: no 'Still failing' at 12:20am");
  const LOC2 = "loc-stopper-overnight";
  const WED = (hh, mm = 0) => TUE(hh, mm) + 86400000;
  await recordError(store, { locationId: LOC2, area: "underwrite", err: new Error("Zillow comps lookup failed (Apify 401)"), now: WED(2) });
  await runSlackPings({ store, locationId: LOC2, saved: ON, deps: noPipeline, now: WED(2, 5) });
  assert.equal(machinePosts(s).length, 1, "2am: held for the morning");
  assert.equal((await store.getJobCursor(LOC2, "machineTrouble")).doc.stoppers.length, 1, "the strip has it now");
  await runSlackPings({ store, locationId: LOC2, saved: ON, deps: noPipeline, now: WED(7, 5) });
  assert.equal(machinePosts(s).length, 2);
  assert.match(said(machinePosts(s)[1]), /<@U012MATT34>/);
});

test("a job that failed twice yesterday and once today isn't called failed twice today", async () => {
  const LOC = "loc-stopper-tries";
  const s = slack();
  const LIVE = { ...ON, aiApiKey: "sk-test", conversationAi: { enabled: true, parties: { agent: { followUp: { enabled: true, ladders: { outreach_nudge: { enabled: true, steps: [2] } } } } } } };
  const yesterday = new Date(TUE(10) - 86400000).toISOString();
  await store.setJobCursor(LOC, "followUp", { at: yesterday, doc: { lastDaily: yesterday, tries: 2, failed: true, error: "GHL timed out", last: { finishedAt: yesterday, status: "error", error: "GHL timed out" } } });
  await runSlackPings({ store, locationId: LOC, saved: LIVE, deps: noPipeline, now: TUE(10, 5) });
  assert.ok(machinePosts(s).every((p) => !/<@U012MATT34>/.test(said(p))), "yesterday's two tries are not today's");
});

// The luxury lane (2026-11-23): a homeowner who answers a lot text is Matt's
// call, and until now the only trace was a Desk row nobody opens. One ping in
// #needs-matt a person a day, with the first name and the street only.
test("a lot owner who answers is one ping in Needs Matt a day, with their first name and the street, never their number or words", async () => {
  const LOC = "loc-owner-answered";
  const s = slack();
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(0) });
  await store.upsertContactProfile(LOC, "ow1", { party: "owner", name: "Hollis Quarrender", phone: "+14255550133" });
  const owner = (minute, ref) => recordEvent({ store, locationId: LOC, contactId: "ow1", party: "owner", type: "lot_owner_replied", at: at(minute),
    address: "4 Fenwick Ln", source: "conversation", ref, dedupeKey: `lot_owner_replied:${ref}`, data: { channel: "sms", call: false } });
  await owner(1, "ra-1");
  await owner(2, "ra-2");
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(3) });
  const posts = s.of("chat.postMessage");
  assert.equal(posts.length, 1, "two texts in a burst are one ping");
  assert.equal(posts[0].body.channel, CH.needsMatt);
  assert.equal(posts[0].body.thread_ts, undefined, "a post of its own");
  const t = said(posts[0]);
  assert.match(t, /<@U012MATT34> Hollis, the owner of \*4 Fenwick Ln\*, answered — call\./);
  assert.doesNotMatch(t, /Quarrender|555/);
  await owner(30, "ra-3");
  await runSlackEvents({ store, locationId: LOC, saved: ON, now: min(31) });
  assert.equal(s.of("chat.postMessage").length, 1, "a third text the same day is still the one ping");
});
