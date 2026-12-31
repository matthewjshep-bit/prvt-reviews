// slack-notify.test.mjs — what the app tells Slack, and where (pure half).

import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeSlack, slackOn, streamOn, slackChannelId, slackUserId, routeEvent, threadKeyFor, foldBlasts,
  renderEvent, renderTier1, renderPing, fullName, acquisitionStatus, dispositionStatus, withStatus, houseStatus, renderMorning, renderEvening, morningCounts, firstName, scrubForSlack, slackLinks, SLACK_EVENT_TYPES,
  renderError, renderJobLate,
} from "./slack-notify.js";

const textOf = (msg) => [msg.text, ...(msg.blocks || []).flatMap((b) => [b.text?.text, ...(b.elements || []).map((e) => e.text)])].filter(Boolean).join("\n");

test("Slack ships off: nothing is on until Matt switches it on with a token and a channel", () => {
  const cfg = normalizeSlack(undefined);
  assert.equal(cfg.enabled, false);
  assert.ok(Object.values(cfg.streams).every((v) => v === false));
  assert.ok(Object.values(cfg.channels).every((v) => v === ""));
  assert.equal(slackOn(cfg, "xoxb-1"), false);
  const on = normalizeSlack({ enabled: true, channels: { acquisitions: "C0ACQ1234" }, streams: { acquisitions: true, underwrites: true } });
  assert.equal(slackOn(on, ""), false, "no token, nothing goes");
  assert.equal(slackOn(on, "xoxb-1"), true);
  assert.equal(streamOn(on, "acquisitions"), true);
  assert.equal(streamOn(on, "underwrites"), false, "a stream with no channel stays quiet");
});

test("a pasted channel link or a lower-case id becomes the channel id; junk is dropped", () => {
  assert.equal(slackChannelId("https://app.slack.com/client/T01ABCDEF/C07TIER1AB"), "C07TIER1AB");
  assert.equal(slackChannelId("c07tier1ab"), "C07TIER1AB");
  assert.equal(slackChannelId("#acquisitions"), "");
  assert.equal(slackUserId("<@U012MATT34>"), "U012MATT34");
  assert.equal(slackUserId("matt"), "");
  assert.equal(normalizeSlack({ appUrl: "javascript:alert(1)" }).appUrl, "https://app.shepflips.com");
  assert.equal(normalizeSlack({ appUrl: "https://app.shepflips.com/" }).appUrl, "https://app.shepflips.com");
});

// Matt, 2026-10-25: "acquisition should just show tier 1s that have been
// flagged, not the whole conversations of all the back-and-forth."
test("only a house reaching Tier 1 posts in #acquisitions; its offer, counter, hot and agreed reply quietly in its thread", () => {
  assert.deepEqual(routeEvent({ type: "ghl_stage_moved", data: { to: "Tier 1" } }).map((r) => [r.stream, r.kind, r.opensOnly]), [["acquisitions", "tier1", true]]);
  assert.deepEqual(routeEvent({ type: "ghl_stage_moved", data: { to: "Tier 2" } }), [], "a card going down isn't news");
  assert.deepEqual(routeEvent({ type: "house_mentioned" }), [], "a house an agent named isn't Tier 1");
  for (const type of ["offer_sent", "offer_countered", "realm_yes", "offer_accepted", "offer_passed"]) {
    const [r] = routeEvent({ type });
    assert.deepEqual([r.stream, r.replyOnly, r.broadcast], ["acquisitions", true, false], type);
  }
  const hot = routeEvent({ type: "note", data: { phrase: "hot — close to a contract" } });
  assert.deepEqual(hot.map((r) => [r.kind, r.replyOnly, r.broadcast]), [["hot", true, false]]);
  assert.deepEqual(routeEvent({ type: "note", data: { phrase: "called, left a message" } }), [], "any other note is quiet");
  assert.deepEqual(routeEvent({ type: "deal_promoted" }).map((r) => r.stream), ["acquisitions", "dispositions"]);
});

test("an underwrite is one message in #underwrites, edited when it lands; its result only replies in a house thread", () => {
  assert.deepEqual(routeEvent({ type: "underwrite_started" }).map((r) => [r.stream, r.update]), [["underwrites", false]]);
  const held = routeEvent({ type: "underwrite_held" });
  assert.deepEqual(held.map((r) => [r.stream, r.update, r.replyOnly]), [["underwrites", true, false], ["acquisitions", false, true]]);
  assert.equal(threadKeyFor(held[0], { data: { jobId: "j1" } }), "run:j1");
});

test("a buyer's own pass or a buyer text never lands in #acquisitions", () => {
  assert.deepEqual(routeEvent({ type: "offer_passed", party: "investor" }), []);
  assert.deepEqual(routeEvent({ type: "investor_passed", party: "investor" }).map((r) => r.stream), ["dispositions"]);
  assert.ok(SLACK_EVENT_TYPES.includes("blast_sent"));
});

test("a house keeps one thread per channel; a card move without an address rides on the live offer's house", () => {
  const route = { stream: "acquisitions", thread: "house" };
  const a = threadKeyFor(route, { address: "1010 Bellevue Way NE, Bellevue, WA 98004", contactId: "ann" });
  const b = threadKeyFor(route, { address: "1010 bellevue way ne, bellevue wa 98004", contactId: "ann" });
  assert.equal(a, b);
  assert.equal(threadKeyFor(route, { contactId: "ann" }, { address: "1010 Bellevue Way NE, Bellevue, WA 98004" }), a);
  assert.equal(threadKeyFor(route, { contactId: "ann" }), "contact:acquisitions:ann");
  assert.equal(threadKeyFor({ stream: "dispositions", thread: "deal" }, { offerId: "o9" }), "deal:o9");
});

test("a wave of buyer texts is one line per deal, not one per buyer", () => {
  const g = foldBlasts([
    { id: "e1", type: "blast_sent", offerId: "o1", address: "5232 S Yakima Ave", at: "2026-10-24T16:00:00Z" },
    { id: "e2", type: "blast_sent", offerId: "o1", address: "5232 S Yakima Ave", at: "2026-10-24T16:01:00Z" },
    { id: "e3", type: "blast_sent", offerId: "o2", address: "9311 12th Pl SE", at: "2026-10-24T16:02:00Z" },
  ]);
  assert.deepEqual(g.map((x) => [x.offerId, x.count]), [["o1", 2], ["o2", 1]]);
  assert.deepEqual(g[0].ids, ["e1", "e2"]);
});

test("a Slack message names the house, the numbers and a first name, never a phone, an email or a full name", () => {
  const route = routeEvent({ type: "offer_countered" })[0];
  const msg = renderEvent(route, { type: "offer_countered", contactId: "ann", address: "1010 Bellevue Way NE, Bellevue, WA", data: { amount: 410000 } },
    { firstName: firstName("Ann Marie Lee"), ours: 386500, locationId: "loc1", summary: "Ann says seller takes 410 if we close in 3 weeks — call 206-555-0142 or ann.lee@example.com" });
  const t = textOf(msg);
  assert.match(t, /1010 Bellevue Way NE/);
  assert.match(t, /\$410,000/);
  assert.match(t, /ours \$386,500/);
  assert.match(t, /\(Ann\)/);
  assert.doesNotMatch(t, /Marie|Lee\b/);
  assert.doesNotMatch(t, /206-555-0142|example\.com/);
  assert.match(t, /\[phone\]/);
  assert.match(t, /app\.gohighlevel\.com\/v2\/location\/loc1\/contacts\/detail\/ann/);
  assert.match(t, /app\.shepflips\.com\/\?view=history&contact=ann&location_id=loc1\|Open in app>/);
});

test("a held underwrite says why, in the app's own words", () => {
  const route = routeEvent({ type: "underwrite_held" })[0];
  const t = textOf(renderEvent(route, { type: "underwrite_held", address: "609 168th Ave NE, Bellevue, WA", data: { jobId: "j", held: ["fewer than 8 photos", "too few comps"] } }));
  assert.match(t, /Underwrite held on \*609 168th Ave NE\*/);
  assert.match(t, /• fewer than 8 photos/);
  assert.match(t, /• too few comps/);
});

test("Slack's control characters in an address are escaped, not read as a link", () => {
  const t = textOf(renderEvent({ kind: "tier1" }, { type: "tier1_added", address: "12 <b>&</b> St" }));
  assert.match(t, /12 &lt;b&gt;&amp;&lt;\/b&gt; St/);
});

test("the needs-Matt post @-mentions him and says where to act", () => {
  const t = textOf(renderPing({ kind: "paper_to_sign", contactId: "ann", title: "1010 Bellevue Way: paperwork to sign", address: "1010 Bellevue Way NE, Bellevue" }, { mattUserId: "U012MATT34", locationId: "loc1" }));
  assert.match(t, /<@U012MATT34>/);
  assert.match(t, /paperwork to sign — in Offers → Needs you/);
});

test("the morning numbers count houses and offers, Tier 1 once per contact", () => {
  const c = morningCounts([
    { type: "ghl_stage_moved", contactId: "a", data: { to: "Tier 1" }, at: "2026-10-24T01:00:00Z" },
    { type: "tier1_added", contactId: "a", at: "2026-10-24T02:00:00Z" },
    { type: "offer_sent", party: "agent", at: "2026-10-24T03:00:00Z" },
    { type: "offer_countered", at: "2026-10-24T03:30:00Z" },
    { type: "underwrite_held", at: "2026-10-24T04:00:00Z" },
    { type: "text_summary", data: { inbound: "hi" }, at: "2026-10-24T05:00:00Z" },
    { type: "offer_sent", party: "agent", at: "2026-10-22T03:00:00Z" },
  ], { since: "2026-10-23T14:00:00Z", until: "2026-10-24T14:00:00Z" });
  assert.equal(c.tier1, 1);
  assert.equal(c.offersSent, 1);
  assert.equal(c.counters, 1);
  assert.equal(c.underwritesHeld, 1);
  assert.equal(c.replies, 1);
  assert.match(textOf(renderMorning(c)), /Offers sent: \*1\*/);
});

// 2026-11-09 audit: 43 houses passed on the 72-hour clock unpriced since
// 10/25, with nothing in the morning post saying which ones were about to go.
// 2026-11-10: three working days, so this is a Thursday at 7am Pacific.
test("the morning post names the houses that pass today unless Matt prices them", async () => {
  const { passesToday } = await import("./slack-notify.js");
  const now = Date.parse("2026-11-12T15:00:00Z");
  const hoursAgo = (h) => new Date(now - h * 3600000).toISOString();
  const needs = {
    c1: { kind: "price", offerId: "o1", landedAt: hoursAgo(60) },   // passes in 12h
    c2: { kind: "price", offerId: "o2", landedAt: hoursAgo(30) },   // in 42h: not today
    c3: { kind: "yes", offerId: "o3", landedAt: hoursAgo(70) },     // a yes never passes
    c4: { kind: "price", offerId: "o4", landedAt: hoursAgo(73) },   // due now: goes on the next tick
    c5: { kind: "price", offerId: null, landedAt: hoursAgo(70) },   // nothing the runner can mark
    c6: { kind: "price", offerId: "o6", landedAt: hoursAgo(80), engine: { grade: "B", open: 238000 } }, // grade B: never
    c8: { kind: "price", offerId: "o8", landedAt: hoursAgo(74), engine: { grade: "C", open: 151000 } }, // grade C: passes like the rest
  };
  const due = passesToday(needs, { now });
  assert.deepEqual(due.map((x) => x.offerId), ["o8", "o4", "o1"], "soonest first");
  assert.equal(due[2].contactId, "c1");
  assert.equal(due[2].passAt, "2026-11-13T03:00:00.000Z", "Thursday 7pm Pacific: 72 working hours after it landed");
  // On a Monday, a house that landed Thursday at 10am has 69 working hours by Tuesday morning (117 clock hours).
  const mon = Date.parse("2026-11-09T15:00:00Z");
  assert.deepEqual(passesToday({ c7: { kind: "price", offerId: "o7", landedAt: new Date(mon - 93 * 3600000).toISOString() } }, { now: mon }), [], "the weekend doesn't count");
  const c = { passesToday: { count: 6, houses: [
    { street: "88 Larkspur Ln", engine: 151000, grade: "C" }, { street: "14 Quarry Rd" }, { street: "6 Ferncliff Ave" },
    { street: "9 Bramble Ct" }, { street: "300 Tidewater Way" }, { street: "2 Juniper Pl" }] } };
  const t = textOf(renderMorning(c));
  assert.match(t, /Passes today unless you price it \(three working days, no grade-A or -B engine number\): \*6\* — 88 Larkspur Ln \(engine \$151,000, grade C\), 14 Quarry Rd, 6 Ferncliff Ave, 9 Bramble Ct, 300 Tidewater Way, …/);
  assert.doesNotMatch(t, /2 Juniper Pl/, "five streets at most");
  assert.doesNotMatch(textOf(renderMorning({})), /Passes today/, "no line when nothing passes");
});

test("the morning post counts the calls we owe", () => {
  assert.match(textOf(renderMorning({ offersSent: 2, callsOwed: 3 })), /Calls we owe: \*3\*/);
  assert.doesNotMatch(textOf(renderMorning({ offersSent: 2, callsOwed: 0 })), /Calls we owe/, "none owed: no line");
  assert.doesNotMatch(textOf(renderMorning({ offersSent: 2 })), /Calls we owe/, "not counted: no line");
});

test("the evening post lists the loose ends by street, never by name, and the machine's failures", () => {
  const t = textOf(renderEvening(
    { sections: [{ key: "accepted", label: "Seller said yes", items: [{ contactName: "Ann Lee", address: "1010 Bellevue Way NE, Bellevue", detail: "yes let's do it" }] }, { key: "held", label: "Underwrites that held", items: [] }] },
    { jobs: [{ label: "Nightly audit", failed: true }], errors: [{ area: "underwrite", count: 3 }] }));
  assert.match(t, /Seller said yes: \*1\* — 1010 Bellevue Way NE/);
  assert.doesNotMatch(t, /Ann|let's do it/);
  assert.doesNotMatch(t, /Underwrites that held/, "an empty section is left out");
  assert.match(t, /1 job failed \(Nightly audit\)/);
  assert.match(t, /underwrite ×3/);
});

// 2026-11-09 audit: last night's leak count sat on the audit's cursor and
// reached nobody, a job that quietly stopped was never named, and the houses
// the 72-hour clock passed unpriced were counted nowhere.
test("the evening post carries last night's leak count and the houses passed unpriced", () => {
  const now = Date.parse("2026-11-10T03:00:00Z");   // 7pm Pacific
  const t = textOf(renderEvening({ sections: [] }, {
    jobs: [{ label: "Needs Matt list", late: true, hoursAgo: 2.5 }, { label: "Nightly audit", failed: true }, { label: "Card sync", late: false }],
    leaks: { total: 7, offersNothing: 3, offersMissed: 2, deals: 1, finishedAt: "2026-11-09T03:40:00Z" },
    passedUnpriced: [{ address: "4410 Larkspur Ln, Renton, WA" }, { address: "88 Quarry Rd, Kent, WA" }],
  }, { now }));
  assert.match(t, /Leaks last night: \*7\* \(3 offers with nothing coming, 2 missed clocks, 1 deal not moving\)/);
  assert.match(t, /Passed unpriced today: \*2\* — 4410 Larkspur Ln, 88 Quarry Rd/);
  assert.match(t, /Late: Needs Matt list \(last ran 2\.5h ago\)/);
  assert.doesNotMatch(t, /Card sync/);
  assert.match(t, /1 job failed \(Nightly audit\)/);
  // An audit from tonight reads as tonight; a stale one (or none) says nothing.
  assert.match(textOf(renderEvening({}, { leaks: { total: 0, finishedAt: "2026-11-10T02:50:00Z" } }, { now })), /Leaks tonight: \*0\*/);
  assert.doesNotMatch(textOf(renderEvening({}, { leaks: { total: 4, finishedAt: "2026-11-07T03:00:00Z" } }, { now })), /Leaks/);
  assert.doesNotMatch(textOf(renderEvening({}, {}, { now })), /Leaks|Passed unpriced|Late/);
});

test("the morning post says what yesterday's AI cost, and when some of it couldn't be priced", () => {
  const t = textOf(renderMorning({ aiSpend: { day: "2026-11-08", usd: 8.75, calls: 43, unpriced: 1, top: [{ feature: "draft", usd: 6.5 }, { feature: "photo_scan", usd: 2.25 }] } }));
  assert.match(t, /AI spend Nov 8: \*\$8\.75\* over 43 calls \(draft \$6\.50, photo_scan \$2\.25\); 1 call on a model with no price/);
  assert.doesNotMatch(textOf(renderMorning({})), /AI spend/);
});

test("an error that comes back after quiet days says it's back; a stopped job says when it last ran", () => {
  assert.match(textOf(renderError({ area: "gmail", message: "gmail token refresh: HTTP 401", count: 9, reopenedAt: "2026-11-09T18:00:00Z" })), /Error back in \*gmail\*/);
  assert.match(textOf(renderError({ area: "gmail", message: "x" })), /New error in \*gmail\*/);
  assert.match(textOf(renderJobLate({ label: "Needs Matt list", hoursAgo: 1.5 })), /Needs Matt list\* hasn't run in 1\.5h/);
});

test("an error with a URL-encoded email in it is scrubbed before Slack sees it", () => {
  const s = scrubForSlack("GHL GET /contacts/search/duplicate?locationId=L1&email=dana.fake%40example.com: 400; also lee%40example.org and %2B12065550142");
  assert.doesNotMatch(s, /dana|lee|example|2065550142|%40|%2B/i, s);
  assert.match(s, /duplicate: 400; also \[email\] and \[phone\]/);
});

test("scrubForSlack takes out phones and emails; firstName drops what isn't a name", () => {
  assert.equal(scrubForSlack("text me at (425) 555-0199 or a@b.co"), "text me at [phone] or [email]");
  assert.equal(firstName("LLC123 Holdings"), "");
  assert.equal(firstName(""), "");
  assert.equal(slackLinks({ locationId: "loc1", path: "/reports", view: "activity" }), "<https://app.shepflips.com/reports?view=activity&location_id=loc1|Open in app>");
});

// Matt, 2026-10-25: "the address flagged, the agent, the full address, and
// then the description, line by line … and then the links underneath."
test("the Tier 1 post is itemized: the house, the agent, the full address, the description, then the links", () => {
  const msg = renderEvent({ kind: "tier1" }, { type: "ghl_stage_moved", contactId: "ann", address: "624 NW Hill St, Seattle, WA 98107", data: { to: "Tier 1", why: "a house they raised" } },
    { firstName: "Ann", fullName: "Ann Marie Lee", summary: "Vacant, needs roof and kitchen; seller wants a quick close — call 206-555-0142", locationId: "loc1" });
  assert.equal(msg.blocks[0].text.text, [
    ":large_green_circle: *Tier 1 flagged: 624 NW Hill St*",
    "*Agent:* Ann Marie Lee",
    "*Address:* 624 NW Hill St, Seattle, WA 98107",
    "*Description:* Vacant, needs roof and kitchen; seller wants a quick close — call [phone]",
  ].join("\n"));
  assert.equal(msg.blocks[1].type, "context");
  assert.match(msg.blocks[1].elements[0].text, /Open in app>.*\|Contact in GHL>/);
  assert.equal(msg.text, "Tier 1 flagged: 624 NW Hill St (Ann)");
});

test("a Tier 1 post with no summary says why it's Tier 1, and a dash for what isn't known", () => {
  const t = renderTier1({ address: "20160 Reed Ln", data: { why: "a house they raised" } }, {}).blocks[0].text.text;
  assert.match(t, /\*Agent:\* —\n/);
  assert.match(t, /\*Description:\* a house they raised$/);
});

test("the GHL app link must be an https link; a full name that isn't one is dropped", () => {
  const link = "https://app.gohighlevel.com/v2/location/LOC1/custom-menu-link/7f7c8c1e";
  assert.equal(normalizeSlack({ appLink: link }).appLink, link);
  assert.equal(normalizeSlack({ appLink: "javascript:alert(1)" }).appLink, "");
  assert.equal(normalizeSlack({}).appLink, "");
  assert.equal(slackLinks({ appLink: link, locationId: "L", path: "/reports" }), `<${link}|Open in app>`, "a post about no one opens the app inside GHL");
  assert.match(slackLinks({ appLink: link, locationId: "L", contactId: "c9" }), /^<https:\/\/app\.shepflips\.com\/\?view=history&contact=c9&location_id=L\|Open in app> · /);
  assert.equal(fullName("  Ann   Marie Lee "), "Ann Marie Lee");
  assert.equal(fullName("206-555-0142"), "");
});

// Matt, 2026-10-25: "we're doing the underwrites by hand" — a skeleton or
// draft-only run made a draft, it didn't hold an underwrite.
test("a draft the app made for Matt to price posts nowhere; a real held underwrite still does", () => {
  assert.deepEqual(routeEvent({ type: "underwrite_held", data: { draftOnly: true, held: ["ready for your comps — the app made a skeleton from the address, nothing looked up"] } }), []);
  assert.deepEqual(routeEvent({ type: "underwrite_held", data: { held: ["ready for your comps — the app made the draft, you price it"] } }), [], "events from before draftOnly was recorded");
  assert.deepEqual(routeEvent({ type: "underwrite_held", data: { held: ["fewer than 8 photos"] } }).map((r) => r.stream), ["underwrites", "acquisitions"]);
});

// Matt, 2026-10-25: "go to the acquisition channel and see what the offer
// status is with the emoji" — one status per house, one per deal.
test("a Tier 1 house's status emoji follows its offer: nothing, sent, countered, hot, agreed or contract, passed", () => {
  const at = (o) => acquisitionStatus(o) && [acquisitionStatus(o).emoji, acquisitionStatus(o).label];
  assert.equal(acquisitionStatus({ status: "draft" }), null, "still waiting on us");
  assert.deepEqual(at({ status: "sent", cashAmount: 386500 }), ["outbox_tray", "Offer sent — $386,500"]);
  assert.deepEqual(at({ status: "countered" }), ["left_right_arrow", "They countered"]);
  assert.deepEqual(at({ status: "sent", hot: { at: "2026-10-25T18:00:00Z", by: "operator" } }), ["fire", "Hot — close to a contract"]);
  assert.deepEqual(at({ status: "accepted" }), ["white_check_mark", "Agreed"]);
  assert.deepEqual(at({ status: "accepted", deal: { stage: "under_contract" } }), ["white_check_mark", "Under contract"]);
  assert.deepEqual(at({ status: "we_passed", passReason: { code: "turnkey" } }), ["x", "We passed — too turnkey"]);
  assert.deepEqual(at({ status: "passed" }), ["x", "They passed"]);
  assert.deepEqual(at({ status: "accepted", deal: { stage: "fell_through" } }), ["x", "The deal fell through"]);
});

test("a deal's status emoji follows its buyers and stage; a pre-sale pitch isn't a buyer looking", () => {
  const ds = (deal) => dispositionStatus({ deal }) && dispositionStatus({ deal }).emoji;
  assert.equal(dispositionStatus({ deal: { stage: "under_contract" } }), null);
  assert.equal(ds({ stage: "under_contract", blasts: [{ wave: 1 }] }), "mega");
  assert.equal(ds({ stage: "under_contract", blasts: [{}], investors: [{ status: "evaluating", source: "presell" }] }), "mega");
  assert.equal(ds({ stage: "under_contract", investors: [{ status: "evaluating" }, { status: "evaluating" }] }), "eyes");
  assert.equal(dispositionStatus({ deal: { stage: "under_contract", investors: [{ status: "evaluating" }, { status: "evaluating" }] } }).label, "2 buyers looking");
  assert.equal(ds({ stage: "under_contract", investors: [{ status: "committed" }] }), "handshake");
  assert.equal(ds({ stage: "buyer_found" }), "handshake");
  assert.equal(ds({ stage: "assigned" }), "memo");
  assert.equal(ds({ stage: "closed" }), "trophy");
  assert.equal(ds({ stage: "fell_through" }), "x");
});

test("the Status line sits under the post's first line, is replaced as it moves, and goes when there's none", () => {
  const blocks = [{ type: "section", text: { type: "mrkdwn", text: "head\n*Agent:* Ann Lee" } }, { type: "context", elements: [{ type: "mrkdwn", text: "links" }] }];
  const one = withStatus(blocks, { emoji: "outbox_tray", label: "Offer sent — $386,500" }, "2026-10-25T18:00:00Z");
  assert.equal(one[0].text.text, "head\n*Status:* :outbox_tray: Offer sent — $386,500 (Oct 25)\n*Agent:* Ann Lee");
  assert.deepEqual(one[1], blocks[1]);
  const two = withStatus(one, { emoji: "x", label: "We passed — too turnkey" }, "2026-10-26T18:00:00Z");
  assert.equal(two[0].text.text, "head\n*Status:* :x: We passed — too turnkey (Oct 26)\n*Agent:* Ann Lee");
  assert.equal(withStatus(two, null)[0].text.text, "head\n*Agent:* Ann Lee");
});

test("hot taken off posts nothing but still moves the house's status", () => {
  assert.deepEqual(routeEvent({ type: "note", data: { phrase: "no longer hot" } }).map((r) => [r.stream, r.statusOnly]), [["acquisitions", true]]);
});

// 3 Horizon Hill Ln, 2026-10-25: one agent's fresh draft and another agent's
// hot counter on the same house. The house is hot.
test("a house's status is the furthest along of every agent's current offer on it", () => {
  const T = "2026-10-20T18:00:00Z";
  const hot = { id: "a", contactId: "a1", status: "countered", hot: { at: T, by: "conversation" }, createdAt: T };
  const draft = { id: "b", contactId: "b1", status: "draft", createdAt: T };
  const passed = { id: "c", contactId: "c1", status: "passed", createdAt: T };
  const sent = { id: "d", contactId: "d1", status: "sent", cashAmount: 300000, createdAt: T };
  assert.equal(houseStatus([draft, hot]).key, "hot");
  assert.equal(houseStatus([draft, hot]).offer.id, "a");
  assert.equal(houseStatus([passed, sent]).key, "sent", "one agent passing doesn't close a house another is live on");
  assert.equal(houseStatus([passed]).key, "passed");
  assert.equal(houseStatus([draft]), null);
});

// 2026-11-09: someone an agent pointed us to for a house was thanked and
// forgotten unless Matt opened the Desk. Names here are invented.
test("a referral shows in the morning post without a phone number", () => {
  const c = morningCounts([
    { type: "referral_mentioned", contactId: "a", at: "2026-11-10T01:00:00Z",
      data: { name: "Juniper Ashgrove", brokerage: "Fernhill Realty", relation: "colleague", phone: "(206) 555-0142", agentFirst: "Wren" } },
    { type: "referral_mentioned", contactId: "b", at: "2026-11-10T02:00:00Z", data: { name: "", relation: "brother", brokerage: "" } },
  ], { since: "2026-11-09T15:00:00Z", until: "2026-11-10T15:00:00Z" });
  const t = textOf(renderMorning(c));
  assert.match(t, /Referrals to reach: \*2\* — Juniper at Fernhill Realty \(from Wren\), their brother \(from an agent\)/);
  assert.doesNotMatch(t, /555|0142|Ashgrove/, "never a phone, never a whole name");
  assert.doesNotMatch(textOf(renderMorning({})), /Referrals/, "none: no line");
});

// Matt, 2026-11-10: the bot never books or promises a call; when someone asks
// for one, or a walkthrough, or names a time, he gets one ping in Needs Matt
// and decides. First name, the house, the time words: never a phone, an
// email or what they wrote.
test("someone who asks for a call is a Needs Matt ping of its own with their first name, the house and the time", () => {
  assert.ok(SLACK_EVENT_TYPES.includes("call_wanted"));
  const [r] = routeEvent({ type: "call_wanted", party: "agent" });
  assert.deepEqual([r.stream, r.kind, r.thread, r.replyOnly, r.opensOnly], ["needsMatt", "call_wanted", null, false, false]);
  const ev = { type: "call_wanted", party: "agent", contactId: "c-41", address: "77 Quillon Ct, Renton, WA 98055",
    data: { intent: "wants_call", wants: "call", when: "Thursday at 2" } };
  const msg = renderEvent(r, ev, { firstName: "Bryn", mattUserId: "U012MATT34", appUrl: "https://app.shepflips.com", locationId: "LOC" });
  const t = textOf(msg);
  assert.match(t, /<@U012MATT34> Bryn wants a call about \*77 Quillon Ct\*\. They named Thursday at 2\. The bot didn't book or promise one/);
  assert.match(msg.text, /^Bryn wants a call about 77 Quillon Ct \(Thursday at 2\)$/);
  assert.match(t, /Open in app/);
  // A buyer who wants to walk a house; no name on the record, no time named.
  const walk = textOf(renderEvent(r, { ...ev, party: "investor", address: "9 Larchmont Pl", data: { intent: "wants_walkthrough", wants: "walkthrough" } }, {}));
  assert.match(walk, /A buyer wants to see \*9 Larchmont Pl\*\. Nothing was booked/);
  assert.doesNotMatch(walk, /They named/);
  // A time that somehow carried a number is scrubbed.
  const leaky = textOf(renderEvent(r, { ...ev, data: { wants: "call", when: "at 3, 425-555-0187" } }, { firstName: "Bryn" }));
  assert.doesNotMatch(leaky, /555-0187/);
});



// The luxury lane (2026-11-23): Matt prices every lot and calls every owner
// who answers, but the reply only made a Desk row, and the Desk is gone. Now
// it's a Needs Matt ping: first name, the street, "answered — call". Never
// what they wrote. One a person a day, however many texts they send.
test("a lot owner who answers is a Needs Matt ping with their first name and the street, once a day", () => {
  assert.ok(SLACK_EVENT_TYPES.includes("lot_owner_replied"));
  assert.ok(SLACK_EVENT_TYPES.includes("gatekeeper_replied"));
  const ev = { id: "e1", type: "lot_owner_replied", party: "owner", contactId: "c-77", address: "4 Fenwick Ln", at: "2026-11-24T18:05:00Z", data: { channel: "sms", call: false } };
  const [r] = routeEvent(ev);
  assert.deepEqual([r.stream, r.kind, r.thread, r.replyOnly, r.opensOnly], ["needsMatt", "owner_answered", null, false, false]);
  assert.equal(r.claim, "owner_answered:c-77:2026-11-24", "one a person a Pacific day");
  assert.equal(routeEvent({ ...ev, id: "e2", at: "2026-11-24T23:50:00Z" })[0].claim, r.claim, "a second text that afternoon is the same ping");
  assert.equal(routeEvent({ ...ev, at: "2026-11-25T18:05:00Z" })[0].claim, "owner_answered:c-77:2026-11-25", "the next day is a new one");
  const msg = renderEvent(r, ev, { firstName: "Hollis", mattUserId: "U012MATT34", appUrl: "https://app.shepflips.com", locationId: "LOC" });
  const t = textOf(msg);
  assert.match(t, /<@U012MATT34> Hollis, the owner of \*4 Fenwick Ln\*, answered — call\./);
  assert.match(msg.text, /^Hollis \(4 Fenwick Ln\) answered — call$/);
  assert.match(t, /Open in app/);
  // No name on the record, no street: still a ping.
  assert.match(textOf(renderEvent(r, { ...ev, address: "" }, {})), /A lot owner answered — call\./);
  // A full address is cut to the street.
  assert.match(textOf(renderEvent(r, { ...ev, address: "4 Fenwick Ln, Hillcrest, WA 98004" }, { firstName: "Hollis" })), /\*4 Fenwick Ln\*, answered/);
  // A gatekeeper (an estate attorney) the same way.
  const g = { id: "e3", type: "gatekeeper_replied", party: "gatekeeper", contactId: "c-9", at: "2026-11-24T18:05:00Z", data: { channel: "sms" } };
  const [gr] = routeEvent(g);
  assert.deepEqual([gr.stream, gr.kind, gr.claim], ["needsMatt", "gatekeeper_answered", "gatekeeper_answered:c-9:2026-11-24"]);
  assert.match(textOf(renderEvent(gr, g, { firstName: "Odile", mattUserId: "U012MATT34" })), /<@U012MATT34> Odile \(a gatekeeper the machine wrote to\) answered — call\./);
});


// The 2026-11-23 buyer audit (dispo-4): a buyer's yes sat four days. The
// Needs Matt ping for a buyer who wants it or wants to see it says call now.
test("a buyer who wants to buy or see a house is a call-now ping", () => {
  const [r] = routeEvent({ type: "call_wanted", party: "investor" });
  const ev = { type: "call_wanted", party: "investor", contactId: "c-9", address: "9 Larchmont Pl, Kent, WA 98030" };
  const buy = textOf(renderEvent(r, { ...ev, data: { intent: "wants_to_buy", wants: "buy", callNow: true } }, { firstName: "Rory" }));
  assert.match(buy, /Call now: Rory wants to buy \*9 Larchmont Pl\*/);
  const walk = textOf(renderEvent(r, { ...ev, data: { intent: "wants_walkthrough", wants: "walkthrough", callNow: true, when: "Saturday" } }, { firstName: "Rory" }));
  assert.match(walk, /Call now: Rory wants to see \*9 Larchmont Pl\*\. They named Saturday\./);
});


// Review 2026-11-23: Reports → Activity was retired, so the morning and
// evening posts' "Open in app" quietly landed on Flow. They open Offers, the
// page Matt works the day from.
test("the morning and evening posts open Offers, not the retired Activity page", () => {
  const ctx = { appUrl: "https://app.example.test", locationId: "loc1" };
  for (const msg of [renderMorning({ offersSent: 1 }, ctx), renderEvening({ sections: [] }, {}, ctx)]) {
    const t = textOf(msg);
    assert.match(t, /<https:\/\/app\.example\.test\/\?view=history&location_id=loc1\|Open in app>/);
    assert.doesNotMatch(t, /activity|\/reports/);
  }
});

// Matt, 2026-12-31: a standing answer of his went in place of the bot's draft. He is told once,
// in Needs Matt: their first name, what they asked about and the street. Never what anyone wrote.
test("a standing answer that went is one Needs Matt ping: who, what they asked about, which house, and none of the words", () => {
  assert.ok(SLACK_EVENT_TYPES.includes("standing_line_sent"));
  const [r] = routeEvent({ type: "standing_line_sent", party: "agent" });
  assert.deepEqual([r.stream, r.kind, r.thread], ["needsMatt", "standing_answer", null]);
  const ev = { type: "standing_line_sent", party: "agent", contactId: "c-41", address: "77 Quillon Ct, Renton, WA 98055", data: { key: "proofOfFunds" } };
  const msg = renderEvent(r, ev, { firstName: "Bryn", mattUserId: "U012MATT34", appUrl: "https://app.shepflips.com", locationId: "LOC" });
  const t = textOf(msg);
  assert.match(t, /<@U012MATT34> Bryn asked about proof of funds on \*77 Quillon Ct\*\. Your standing answer went; the rest is yours\./);
  assert.match(msg.text, /^Bryn asked about proof of funds on 77 Quillon Ct: your standing answer went$/);
  assert.match(t, /Open in app/);
  assert.doesNotMatch(t, /Proof of funds goes out|written offer/, "the line itself is never posted");
  // No name on the record, no house, a key nobody knows.
  const bare = textOf(renderEvent(r, { type: "standing_line_sent", data: { key: "nope" } }, {}));
  assert.match(bare, /An agent asked about something that's yours\. Your standing answer went/);
});
