// manual-pricing-book.test.mjs — what the bot reads, and may say, while a
// person prices every house (2026-12-16). Matt's hard limit: the bot keeps
// what it has learned. The one thing that changes is a number the app made,
// that nobody approved and the agent was never given, on a house still open.
//
// Each test reads the same book twice: once as it was before manual pricing
// (no `waits`), once with it. What isn't that number must come out the same.
// Invented people and houses.
//
//   node --test manual-pricing-book.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { loadAgentContext } from "./conversation-context.js";
import { appNumberUnchecked } from "./shared/offer-status.js";

const NOW = Date.parse("2026-12-10T18:00:00Z");
const QUARRY = "2210 Quarry Ave N, Shoreline, WA 98133";
const FERN = "418 Fern Hollow Rd, Kent, WA 98030";
// The app's own number: an underwrite priced it, nobody approved it, nothing went out.
const app = (over = {}) => ({
  id: "o1", contactId: "a1", address: QUARRY, status: "new", cashAmount: 367500, askingPrice: 450000, arv: 602000, repairs: 100000,
  terms: { closingDays: 21, earnestMoney: 1000, inspectionDays: 14 }, createdAt: "2026-12-01T18:00:00Z", sends: [], statusHistory: [],
  autoUnderwrite: { jobId: "j1", startedAt: "2026-12-01T17:50:00Z" }, ...over,
});
// Another house of theirs in play, so a text that names no house could be about either.
const other = (over = {}) => ({ id: "o2", contactId: "a1", address: FERN, status: "draft", cashAmount: null, createdAt: "2026-12-01T10:00:00Z", autoUnderwrite: { draftOnly: true, held: ["ready for your comps"] }, ...over });

const storeOf = (rows, { events = [], drafts = [] } = {}) => ({
  listOffers: async () => rows, getContactProfile: async () => null, listContactEvents: async () => events,
  listReplyDrafts: async (_l, { status = null } = {}) => drafts.filter((d) => !status || d.status === status),
});
// `older`: the thread from before the 60 messages the bot reads, for readOlder.
const olderReads = [];
const read = (rows, { transcript = "", manual = true, saved = {}, engineMode = false, older = null, ...rest } = {}) =>
  loadAgentContext({ store: storeOf(rows, rest), locationId: "l", contactId: "a1", now: NOW, showMath: true, mattPrices: true, transcript, engineMode,
    highStakes: { enabled: true, overAmount: 300000 }, waits: manual ? (o) => appNumberUnchecked(o, saved) : null,
    ...(older == null ? {} : { readOlder: async () => { olderReads.push(older); return older; } }) });
// Before and with manual pricing: the text, what it may say, and the claims check.
async function same(rows, opts, why) {
  const [was, now] = [await read(rows, { ...opts, manual: false }), await read(rows, opts)];
  assert.equal(now.text, was.text, why);
  assert.deepEqual(now.amounts, was.amounts, why);
  assert.deepEqual(now.staleAmounts, was.staleAmounts, why);
  assert.deepEqual(now.offers.numbers, was.offers.numbers, why);
  assert.deepEqual(now.claims, was.claims, why);
  return now;
}
const hides = (ctx, why) => {
  assert.match(ctx.text, /NO NUMBER YET \(priced by hand\)/, why);
  assert.doesNotMatch(ctx.text, /367,?500|602,?000|100,?000/, why);
  for (const n of [367500, 367000, 365000, 602000, 100000]) assert.ok(!ctx.amounts.includes(n), `${why}: ${n}`);
};

test("a lower number Matt typed by hand was lost from the bot's book, because the text didn't name the house", async () => {
  const transcript = `[2026-12-02 18:00] US sms: Any update on 418 Fern Hollow?\n[2026-12-04 18:00] US sms: Could go up a little to $235k but that's the number that works for a flip`;
  for (const status of ["new", "countered", "no_response", "we_passed"]) {
    const ctx = await same([app({ status }), other()], { transcript }, status);
    assert.match(ctx.text, /WE CAME DOWN TO \$235,000/, status);
    assert.ok(ctx.amounts.includes(235000) && ctx.staleAmounts.includes(367500), status);
  }
});

test("a house we passed on told the bot to ask the seller's number, beside 'we walked away'", async () => {
  for (const status of ["we_passed", "passed", "unavailable", "no_response"]) {
    const rows = [app({ status, statusAt: "2026-12-05T18:00:00Z", statusNote: "too turnkey for us" })];
    const [was, now] = [await read(rows, { manual: false }), await read(rows)];
    assert.equal(now.text, was.text, status);
    assert.doesNotMatch(now.text, /NO NUMBER YET/, status);
    assert.deepEqual(now.offers.numbers, was.offers.numbers, status);
    assert.deepEqual(now.claims, was.claims, status);
    assert.ok(was.amounts.includes(367500) && !now.amounts.includes(367500), `${status}: nobody approved it, so it still isn't one to say`);
    assert.ok(!now.amounts.includes(602000), status);
    assert.ok(now.amounts.includes(450000) && now.amounts.includes(1000), `${status}: the asking price and the terms are`);
  }
});

test("an open house nobody has priced loses the app's number and keeps everything else the bot was told about it", async () => {
  const history = [{ ts: "2026-12-05T18:00:00Z", status: "countered", amount: 440000 }];
  const transcript = `[2026-12-04 18:00] US sms: working the numbers on the other one. Still thinking 415k is the floor for the estate?`;
  for (const status of ["draft", "new", "countered"]) {
    const row = app({ status, statusHistory: history, statusNote: "countered at $440,000", hot: { at: "2026-12-05T18:00:00Z", note: "taking it to the seller", signal: "warm", by: "conversation" } });
    const rows = [row, other()];
    const [was, now] = [await read(rows, { transcript, manual: false }), await read(rows, { transcript })];
    hides(now, status);
    // Word for word, only our number and the sums behind it are gone.
    const line = (c) => c.text.split("\n").find((l) => l.startsWith(`- ${QUARRY}`));
    const kept = line(was).replace(/^.*?(?=\(asking)/, "").replace(/ \[our math:.*?\](?= )/, "");
    assert.equal(line(now).replace(/^.*?(?=\(asking)/, ""), kept, status);
    assert.match(kept, /WE TEXTED \$415,000.*NOT our number/, status);
    assert.match(kept, /they countered at \$440,000/, status);
    assert.equal(now.claims.houses.find((h) => h.address === QUARRY).unpriced, status !== "countered", "nor may it promise a time for one");
  }
});

// Found 2026-12-16 by replaying 2,195 texts: main already kept such a number
// back, so there was nothing for manual pricing to take out. It changed the
// line all the same, and the claims check held or rewrote 11 replies that used
// to go by themselves.
test("a house whose number the bot already wasn't told read differently once you priced by hand, and replies about it were held", async () => {
  for (const rows of [[app()], [app(), other()]]) {
    const ctx = await same(rows, { engineMode: true }, "priced before the engine, never sent");
    assert.match(ctx.text, /not sent: being re-priced \(no number yet\)/);
    for (const n of [367500, 602000, 100000]) assert.ok(!ctx.amounts.includes(n), String(n));
    assert.equal(ctx.claims.houses.find((h) => h.address === QUARRY).unpriced, false);
  }
  // With an older row of ours behind it too.
  const letter = app({ id: "o0", cashAmount: 340000, status: "sent", createdAt: "2026-11-20T18:00:00Z", sends: [{ ts: "2026-11-20T19:00:00Z", channels: ["sms"], results: { sms: { ok: true } } }] });
  await same([app(), letter], { engineMode: true }, "an older letter behind it");
  // The engine's own number was one to say on main, so that one is taken out.
  hides(await read([app({ autoUnderwrite: { basis: "engine", startedAt: "2026-12-01T17:50:00Z" } }), other()], { engineMode: true }), "the engine's own");
});

test("a number given on a call, in an email under the greeting, or by a float still reads as ours", async () => {
  const rows = [app(), other()];
  const call = (who, words) => `[2026-12-04 18:00] US call TRANSCRIPT:\n\nSpeaker 1: Hi there. \nSpeaker ${who}: ${words}`;
  await same(rows, { transcript: call(0, "On the Quarry house we can do 367,500 cash.") }, "a call");
  await same(rows, { transcript: "[2026-12-04 18:00] THEM call TRANSCRIPT:\nSpeaker 2: So we'd be at 367 on it." }, "a call with nobody labelled");
  await same(rows, { transcript: "[2026-12-04 18:00] US email: Hi Dana,\n\nOn Quarry we can do $367,500 as-is.\n\nMatt" }, "an email");
  await same(rows, { events: [{ type: "call_summary", at: "2026-12-04T18:00:00Z", address: QUARRY, data: { summary: "Walked the roof. We offered $367,500 and Dana will take it to the seller." } }] }, "a call on the timeline");
  await same(rows, { drafts: [{ id: "d1", status: "sent", sentAt: "2026-12-04T18:00:00Z", outbound: { kind: "realm_check", offerId: "o1" } }] }, "a float older than the thread we read");
  for (const [why, opts] of Object.entries({
    "their own figure on the call": { transcript: call(1, "The seller wants 367 on it.") },
    "the same figure on their other house": { transcript: "[2026-12-04 18:00] US sms: On 418 Fern Hollow we can do 367,500." },
    "what they quoted back in an email": { transcript: "[2026-12-04 18:00] US email: Thanks Dana.\nOn Dec 3, 2026 Dana wrote:\n> someone else is at $367,500" },
    "the seller's ask on a call": { events: [{ type: "call_summary", at: "2026-12-04T18:00:00Z", data: { summary: "Seller wants $367,500." } }] },
    "a float still waiting to go": { drafts: [{ id: "d1", status: "draft", outbound: { kind: "realm_check", offerId: "o1" } }] },
  })) hides(await read(rows, opts), why);
});

// Found 2026-12-16 in the live threads: nine houses over a million, each with
// our number texted as "around 1.195M", and one typed "draft an offer at $275".
test("a number we texted as 1.195M, $275 or the 360s was taken for one they never had", async () => {
  const said = (words, cashAmount) => same([app({ cashAmount, arv: 2000000 }), other()], { transcript: `[2026-12-04 18:00] US sms: ${words}` }, words);
  for (const words of ["On 2210 Quarry we can likely do around 1.195M as-is, cash, 10 to 14 day close", "We'd be at $1.2 million on 2210 Quarry", "On 2210 Quarry we can do 1.19 mil", "Would they take the 1.195 we were at on 2210 Quarry?", "1195000 cash on 2210 Quarry"]) await said(words, 1195000);
  for (const words of ["Would it make sense to draft an offer at $367 on 2210 Quarry?", "On 2210 Quarry we'd be in the 360s", "367.5 cash on 2210 Quarry"]) await said(words, 367500);
  for (const words of ["It sits on 1.19 acres at 2210 Quarry", "2210 Quarry has 1.2 baths and the seller is asking 1.4M", "2210 Quarry is 1.2 miles out"]) {
    const ctx = await read([app({ cashAmount: 1195000, arv: 2000000 }), other()], { transcript: `[2026-12-04 18:00] US sms: ${words}` });
    assert.match(ctx.text, /NO NUMBER YET/, words);
  }
});

// The bot reads the last 60 messages. On a busy thread the text that carried
// our number is further back than that (one open house on 2026-12-16).
test("a number the bot or Matt texted was forgotten once 60 more messages had come and gone", async () => {
  const sent = (over) => ({ id: "d1", status: "sent", sentAt: "2026-10-31T22:07:00Z", createdAt: "2026-10-31T22:06:00Z", inbound: "What can you do on 2210 Quarry?", ...over });
  const why = { transcript: "[2026-12-04 18:00] US sms: Any update from the seller?" };
  await same([app(), other()], { ...why, drafts: [sent({ reply: "On 2210 Quarry we'd likely land around 367ish as-is." })] }, "the bot's own reply");
  await same([app(), other()], { ...why, drafts: [sent({ reply: "Let me look.", sentText: "On 2210 Quarry we can do 367,500." })] }, "one Matt edited");
  await same([app(), other()], { ...why, drafts: [sent({ status: "dismissed", sentAt: null, dismissedAt: "2026-10-31T22:07:00Z", reply: "Let me look.", answeredWith: "On 2210 Quarry we can do 367,500." })] }, "one he answered himself");
  hides(await read([app(), other()], { ...why, drafts: [sent({ status: "dismissed", sentAt: null, dismissedAt: "2026-10-31T22:07:00Z", reply: "On 2210 Quarry we can do 367,500." })] }), "one that never left");
  hides(await read([app(), other()], { ...why, drafts: [sent({ reply: "On 418 Fern Hollow we can do 367,500." })] }), "another house");
});

// The drafts on file don't hold a text Matt typed straight into GHL. On a
// busy thread it sat further back than the 60 messages the bot reads, so the
// number read as never given (2 open houses and 2 passed in the 2026-12 replay).
test("a number Matt typed straight into GHL was forgotten once 60 more messages had come and gone", async () => {
  const why = { transcript: "[2026-12-04 18:00] US sms: Any update from the seller?" };
  const older = "[2026-10-31 22:07] THEM sms: What can you do on 2210 Quarry?\n[2026-10-31 22:09] US sms: On 2210 Quarry we can do 367,500.";
  for (const status of ["new", "countered", "passed", "we_passed"]) await same([app({ status }), other()], { ...why, older }, status);
  // Read only when a number still looks unsaid, and never with pricing on.
  olderReads.length = 0;
  hides(await read([app(), other()], { ...why, older: "[2026-10-31 22:09] US sms: On 418 Fern Hollow we can do 367,500." }), "another house");
  assert.equal(olderReads.length, 1);
  await read([app(), other()], { transcript: "[2026-12-04 18:00] US sms: On 2210 Quarry we can do 367,500.", older });
  await read([app(), other()], { ...why, older, manual: false });
  assert.equal(olderReads.length, 1, "nothing to ask, nothing read");
});

// A replay of the 2026-11 threads: Matt texted a round number of his own above
// the app's, with a comma after it, and the reader passed over it. The next
// reply was told the house had no number yet, where before it was told ours.
test("a round number Matt typed by hand with a comma after it read as if the agent had no number from us", async () => {
  for (const words of ["Repairs look heavy. On 2210 Quarry we could do 375, if the seller can get there.", "On 2210 Quarry we'd get to 375 I think", "Is 2210 Quarry still available? If the seller would look at something around 375 I'm still game to have you write it up."]) {
    for (const status of ["draft", "new"]) {
      const rows = [app({ status }), other()];
      const transcript = `[2026-12-04 18:00] US sms: ${words}`;
      const [was, now] = [await read(rows, { transcript, manual: false }), await read(rows, { transcript })];
      assert.equal(now.text, was.text, `${status}: ${words}`);
      assert.doesNotMatch(now.text, /2210 Quarry[^\n]*NO NUMBER YET/, `${status}: ${words}`);
      assert.deepEqual(now.offers.numbers, was.offers.numbers, `${status}: ${words}`);
      assert.deepEqual(now.claims, was.claims, `${status}: ${words}`);
      assert.ok(!now.amounts.includes(367500), `${status}: the app's own number still isn't one to say: nobody approved it and they were told 375`);
    }
  }
});

// The reader above took any 3-4 digit figure after "at" or "around" with a
// comma or an "I" after it as a price, so a time to call, or a house number,
// read as a number we gave, and the bot was told the app's own number.
test("a time Matt texted to call, like 'at 430,', read as a number the agent had from us", async () => {
  for (const words of [
    "Can I call you at 430, I have a quick question on 2210 Quarry",
    "On 2210 Quarry, I'll be around 330, I think",
    "Free to talk at 415, I can call then about 2210 Quarry",
    "2210 Quarry looks good. I could be there at 1015, I think",
    "Can I call you at 430, I have a question on the offer for 2210 Quarry",
    "I can fit you in at 430, I think, to go over the offer on 2210 Quarry",
    "Got your info from a recent flip at 925 I St NE, any interest in 2210 Quarry?",
  ]) {
    for (const status of ["draft", "new"]) hides(await read([app({ status }), other()], { transcript: `[2026-12-04 18:00] US sms: ${words}` }), `${status}: ${words}`);
  }
});

// The fix above went too far: it took a number as ours only when its whole
// sentence talked money and named no time anywhere, so a price with "today",
// "call" or "under ask" later in the sentence was dropped again. Only a figure
// that is itself a time (right after "call you at", "free at", "I'll be
// around", "fit you in at") or a house number ("925 I St") is left out;
// "I'd be around 260" is how Matt texts a price.
test("a price Matt typed by hand, with 'today' or 'call you' later in the sentence, read as if the agent had no number from us", async () => {
  for (const words of [
    "Thanks for the photos of 2210 Quarry. We'd be at 375, I can send it over today.",
    "Thanks for the photos of 2210 Quarry. How about 375, I can call you to go over it?",
    "On 2210 Quarry we're at 375, I can have paper to you tomorrow.",
    "Thanks for the photos of 2210 Quarry. Could you take it to them at 375, I know it's under ask?",
    "Thanks for the photos of 2210 Quarry. Can we go 375, I think it works for everyone?",
    "Thanks for the photos of 2210 Quarry. We can do 375, I think that's fair.",
    "On 2210 Quarry I'd be around 375, I think.",
  ]) {
    for (const status of ["draft", "new"]) {
      const rows = [app({ status }), other()];
      const transcript = `[2026-12-04 18:00] US sms: ${words}`;
      const [was, now] = [await read(rows, { transcript, manual: false }), await read(rows, { transcript })];
      assert.equal(now.text, was.text, `${status}: ${words}`);
      assert.doesNotMatch(now.text, /2210 Quarry[^\n]*NO NUMBER YET/, `${status}: ${words}`);
      assert.deepEqual(now.offers.numbers, was.offers.numbers, `${status}: ${words}`);
      assert.deepEqual(now.claims, was.claims, `${status}: ${words}`);
      assert.ok(!now.amounts.includes(367500), `${status}: they were told 375, not the app's number`);
    }
  }
});

test("the letter they have is still our number when the app has re-priced the house since", async () => {
  const letter = app({ id: "o0", cashAmount: 340000, status: "sent", createdAt: "2026-11-20T18:00:00Z", sends: [{ ts: "2026-11-20T19:00:00Z", channels: ["sms"], results: { sms: { ok: true } } }] });
  const ctx = await read([app(), letter]);
  assert.match(ctx.text, /our cash offer \$340,000/);
  assert.match(ctx.text, /1 older offer/);
  assert.doesNotMatch(ctx.text, /367,?500|NO NUMBER YET/);
  assert.ok(ctx.amounts.includes(340000) && !ctx.amounts.includes(367500));
  // One we passed on since stays passed: the open row is the house.
  hides(await read([app(), { ...letter, status: "we_passed" }]), "reopened");
});

test("a price we texted before the app moved it doesn't make the app's new number one to say", async () => {
  const transcript = "[2026-11-25 18:00] US sms: On 2210 Quarry we'd likely land around 340k";
  const rows = [app()];
  const [was, now] = [await read(rows, { transcript, manual: false }), await read(rows, { transcript })];
  assert.equal(now.text, was.text);
  assert.deepEqual(now.offers.numbers, was.offers.numbers, "so the gate still measures against what we texted");
  assert.ok(was.amounts.includes(367500) && !now.amounts.includes(367500));
  // Said the rough way, it is the same number.
  await same(rows, { transcript: "[2026-12-02 18:00] US sms: On 2210 Quarry we'd likely land around 365k" }, "rounded down");
});

test("the value and the work we already texted them can still be said back", async () => {
  const transcript = "[2026-12-02 18:00] US sms: On 2210 Quarry I'm thinking 602k fixed up and about 100k of work. What do you think?";
  const ctx = await read([app(), other()], { transcript });
  assert.ok(ctx.amounts.includes(602000) && ctx.amounts.includes(100000));
  assert.ok(!ctx.amounts.includes(367500));
  assert.match(ctx.text, /NO NUMBER YET/);
  const big = await read([app({ cashAmount: 1195000, arv: 1602000 }), other()], { transcript: "[2026-12-02 18:00] US sms: On 2210 Quarry I'm thinking 1.6M fixed up. What do you think?" });
  assert.ok(big.amounts.includes(1602000) && !big.amounts.includes(1195000), "over a million too");
});

test("a number a person typed, or one the app made with automatic pricing on, reads as it always did", async () => {
  const form = await same([app({ status: "draft", autoUnderwrite: undefined }), other()], {}, "an offer form filled in by hand");
  assert.match(form.text, /our cash offer \$367,500/);
  await same([app({ approved: { amount: 367500, at: "2026-12-02T18:00:00Z" } })], {}, "approved");
  for (const status of ["draft", "new"]) {
    const on = await same([app({ status })], { saved: { autoPricing: { enabled: true } } }, `automatic pricing on, ${status}`);
    assert.match(on.text, /our cash offer \$367,500/);
  }
  await same([other()], {}, "a house with no number at all");
  // One the engine was going to price again reads as it did once they've answered it.
  await same([app({ realm: { answer: "yes", at: "2026-12-03T18:00:00Z" } })], { engineMode: true }, "answered");
});
