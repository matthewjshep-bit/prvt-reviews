// offer-place.test.jsx — which tab an offer is in, its one status word, its
// one next step, and who needs a person (offer-place.js). Names invented.
import { test, expect } from "vitest";
import { annotateCurrent } from "@shared/current-offer.js";
import { ALL, TABS, askOf, negotiating, isRecent, matches, needsYou, nextStep, numberOut, orderOf, placeOf, statusWord, tabFromKey, theirNumber, whenText, byNeed, doneSince, offersNeedCount } from "../offer-place.js";
import { draftButton } from "../pane-model.js";

// Tuesday 2026-12-15, 10am Pacific.
const NOW = Date.parse("2026-12-15T18:00:00Z");
const ctx = { now: NOW, settings: null };
const ago = (d) => new Date(NOW - d * 86400000).toISOString();
const inDays = (d) => ago(-d);
const went = (d = 2, ok = true) => [{ ts: ago(d), channels: ["sms"], results: { sms: { ok } } }];
let n = 0;
const row = (over = {}) => ({ id: `o${++n}`, contactId: `c${n}`, contactName: `Agent ${n}`, address: `${100 + n} Sample Ln, Kent, WA`, cashAmount: 300000, createdAt: ago(3), pdfUrl: "x.pdf", ...over });
const out = (over = {}) => row({ status: "sent", sends: went(), nextFollowUp: { who: "machine", kind: "offer_nudge", label: "Nudge", at: inDays(2) }, ...over });
const AI = { autoUnderwrite: { jobId: "j1", at: ago(1) } };
const placed = (list, needs = [], held = []) => needsYou(annotateCurrent(list), needs, held);

/* ---------- the tabs ---------- */

test("every current offer that isn't a deal is in exactly one tab; a deal and a replaced offer are in none", () => {
  const book = [
    row({ id: "unpriced", status: "draft", cashAmount: 0 }), row({ id: "priced", status: "new" }), row({ id: "auto", status: "new", ...AI }),
    row({ id: "old-draft", status: "draft", createdAt: ago(90) }),
    out({ id: "sent" }), out({ id: "texted", status: "new", sends: [], floatSentAt: ago(2) }), out({ id: "countered", status: "countered", counter: { amount: 340000 } }),
    out({ id: "hot", hot: { at: ago(1), by: "operator" } }), out({ id: "stuck", nextFollowUp: { kind: "none", at: null } }), out({ id: "failed", sends: went(1, false) }),
    out({ id: "accepted-no-deal", status: "accepted" }),
    row({ id: "they-passed", status: "passed" }), row({ id: "we-passed", status: "we_passed" }), row({ id: "gone", status: "unavailable" }), out({ id: "quiet", status: "no_response" }),
    out({ id: "deal", status: "accepted", deal: { stage: "under_contract" } }), out({ id: "closed", status: "accepted", deal: { stage: "closed" } }),
    row({ id: "replaced", status: "new", supersededBy: { id: "priced" } }),
  ];
  const keys = TABS.map((t) => t.key);
  const place = Object.fromEntries(book.map((o) => [o.id, placeOf(o, ctx)]));
  for (const id of ["deal", "closed", "replaced"]) expect(place[id], id).toBe(null);
  for (const o of book) if (!o.deal && !o.supersededBy) expect(keys, o.id).toContain(place[o.id]);
  const inTab = (key) => Object.keys(place).filter((id) => place[id] === key);
  expect(inTab("needs")).toEqual(["stuck", "failed", "accepted-no-deal"]);
  expect(inTab("notsent")).toEqual(["unpriced", "priced", "auto", "old-draft"]);
  expect(inTab("negotiating")).toEqual(["countered", "hot"]);
  expect(inTab("active")).toEqual(["sent", "texted"]);
  expect(inTab("done")).toEqual(["they-passed", "we-passed", "gone", "quiet"]);
  // Each has a status word, and everything still open says what's next.
  for (const o of book) {
    expect(statusWord(o, ctx).label, o.id).toBeTruthy();
    if (["needs", "notsent"].includes(place[o.id])) expect(nextStep(o, ctx)?.label, o.id).toBeTruthy();
    if (["active", "negotiating"].includes(place[o.id])) expect(nextStep(o, ctx).who, o.id).toBe("auto");
    if (place[o.id] === "done") expect(nextStep(o, ctx), o.id).toBe(null);
  }
});

test("a link to one of the twenty old filters opens the tab those rows are in now", () => {
  for (const t of TABS) expect(tabFromKey(t.key)).toEqual({ tab: t.key, older: false });
  const now = (k) => tabFromKey(k).tab;
  for (const k of ["needs-price", "needs-paper", "needs-yes", "focus", "nofollow", "letters"]) expect(now(k), k).toBe("needs");
  for (const k of ["draft", "ai", "olddraft", "filed", "duplicates"]) expect(now(k), k).toBe("notsent");
  for (const k of ["hot", "countered", "negotiating"]) expect(now(k), k).toBe("negotiating");
  for (const k of ["sent", "automatic", "accepted"]) expect(now(k), k).toBe("active");
  for (const k of ["responded", "passed", "offmarket"]) expect(now(k), k).toBe("done");
  expect(tabFromKey("olddraft").older).toBe(true);
  expect(now("all")).toBe(ALL.key);
  expect(now("bogus")).toBe(null);
  expect(now("")).toBe(null);
});

// Audit 2026-12-10 (UX10-F3): 60 of the 88 drafts were over 30 days old, and
// this week's sat under them.
test("drafts nobody touched in 14 days fold away; one priced or texted since does not", () => {
  const fresh = (over) => isRecent(row(over), ctx);
  expect(fresh({ status: "draft", createdAt: ago(45) })).toBe(false);
  expect(fresh({ status: "draft", createdAt: ago(2) })).toBe(true);
  expect(fresh({ status: "draft", createdAt: ago(14) })).toBe(true);
  expect(fresh({ status: "new", createdAt: ago(30), requotes: [{ ts: ago(1) }] })).toBe(true);
  // Publishing a held draft keeps its createdAt and writes only its status.
  expect(fresh({ status: "new", createdAt: ago(30), statusHistory: [{ status: "draft", ts: ago(30) }, { status: "new", ts: ago(0) }] })).toBe(true);
  expect(fresh({ status: "new", createdAt: ago(30), approved: { amount: 300000, at: ago(1), by: "revise" } })).toBe(true);
  // A status that isn't a pricing doesn't make an old row fresh.
  expect(fresh({ status: "draft", createdAt: ago(30), statusHistory: [{ status: "we_passed", ts: ago(0) }] })).toBe(false);
  // One with an automatic step still coming is never folded out of sight.
  expect(fresh({ status: "draft", createdAt: ago(45), nextFollowUp: { who: "machine", kind: "float", at: inDays(1) } })).toBe(true);
});

/* ---------- the status word and the next step ---------- */

test("one status word each, from no price to how it ended", () => {
  const word = (o) => statusWord(o, ctx).label;
  expect(word(row({ status: "draft", cashAmount: 0 }))).toBe("Needs a price");
  expect(word(row({ status: "new", ...AI }))).toBe("Check the price");
  expect(word(row({ status: "new" }))).toBe("Priced");
  expect(word(out())).toBe("Sent");
  expect(word(out({ hot: { at: ago(1), by: "operator" } }))).toBe("Hot");
  expect(word(out({ status: "countered" }))).toBe("Countered");
  expect(word(row({ status: "passed" }))).toBe("They passed");
  expect(word(row({ status: "we_passed" }))).toBe("We passed");
  expect(word(row({ status: "unavailable" }))).toBe("No longer available");
  expect(word(out({ status: "no_response" }))).toBe("No reply");
  expect(word(out({ status: "accepted" }))).toBe("Accepted");
  expect(word(out({ status: "accepted", deal: { stage: "under_contract" } }))).toBe("Under contract");
  expect(word(out({ supersededBy: { id: "x" } }))).toBe("Replaced");
});

test("a number worked out automatically says Check the price until a person stands behind it, and its button opens the form, not Send", () => {
  const auto = row({ status: "new", ...AI });
  expect(nextStep(auto, ctx)).toMatchObject({ label: "Check the price", action: "price" });
  const approved = { ...auto, approved: { amount: 300000, at: ago(1), by: "revise" } };
  expect(statusWord(approved, ctx).label).toBe("Priced");
  expect(nextStep(approved, ctx)).toMatchObject({ label: "Send", action: "send" });
  // Hot doesn't skip the look.
  const hot = { ...auto, hot: { at: ago(1), by: "operator", reason: "agent is writing it up" } };
  expect(nextStep(hot, ctx)).toMatchObject({ label: "Check the price", action: "price" });
  expect(nextStep(hot, ctx).why).toContain("our number hasn't gone out");
});

// 2026-12-16: the row said Priced and Price it, and the same offer opened on Check the price.
test("a draft the app priced by itself says Check the price in the list and when it's open, until someone approves it", () => {
  const draft = row({ status: "draft", cashAmount: 545000, ...AI });
  for (const o of [draft, { ...draft, needsMatt: { kind: "price", why: "Price it: the agent has waited 2 days for our number", at: ago(2) } }]) {
    expect(statusWord(o, ctx).label).toBe("Check the price");
    expect(nextStep(o, ctx)).toMatchObject({ label: "Check the price", action: "price" });
    expect(draftButton(o).label).toBe("Check the price");
  }
  const approved = { ...draft, approved: { amount: 545000, at: ago(0), by: "operator" } };
  expect([statusWord(approved, ctx).label, nextStep(approved, ctx).label, draftButton(approved).label]).toEqual(["Priced", "Review and send", "Review and send"]);
  // A row made with nothing looked up: the price on it is a person's.
  const bare = row({ status: "draft", cashAmount: 545000, autoUnderwrite: { ...AI.autoUnderwrite, skeleton: true } });
  expect([statusWord(bare, ctx).label, nextStep(bare, ctx).label, draftButton(bare).label]).toEqual(["Priced", "Review and send", "Review and send"]);
});

test("no terms go out on a price nobody has checked, even when they said yes", () => {
  const yes = row({ status: "new", ...AI, needsMatt: { kind: "yes", reason: "writing_up", why: "They're writing it up", at: ago(1) } });
  expect(nextStep(yes, ctx)).toMatchObject({ label: "Check the price", action: "price", rank: 0 });
  expect(nextStep(out({ needsMatt: yes.needsMatt }), ctx).label).toBe("Send terms");
});

test("a row that isn't sent has one button: price it, look it over, or send it", () => {
  expect(nextStep(row({ status: "draft", cashAmount: 0 }), ctx)).toMatchObject({ label: "Price it", action: "price" });
  // A draft has no written offer to attach yet: the form makes it.
  expect(nextStep(row({ status: "draft" }), ctx)).toMatchObject({ label: "Review and send", action: "price" });
  expect(nextStep(row({ status: "new" }), ctx)).toMatchObject({ label: "Send", action: "send" });
  // The app is about to send it: no button that would send it twice.
  const queued = nextStep(row({ status: "new", nextFollowUp: { who: "machine", kind: "queued", at: inDays(0.1), label: "Letter queued" } }), ctx);
  expect(queued.who).toBe("auto");
  expect(queued.text).toMatch(/^Automatic · sending today /);
});

test("what goes by itself says Automatic and when; what you stopped says so", () => {
  const says = (next) => nextStep(out({ nextFollowUp: next }), ctx);
  expect(says({ who: "machine", kind: "offer_nudge", at: inDays(2), label: "Nudge" }).text).toBe("Automatic · follow-up text Thu");
  expect(says({ who: "machine", kind: "offer_nudge", at: inDays(1) }).text).toBe("Automatic · follow-up text tomorrow");
  expect(says({ who: "machine", kind: "hot_push", at: inDays(1) }).text).toBe("Automatic · asks for the write-up tomorrow");
  expect(says({ stale: true }).text).toBe("Updating…");
  expect(says({ who: null, kind: "stopped", label: "Paused", until: inDays(3) }).text).toBe("Paused by you until Fri");
  expect(says({ who: null, kind: "stopped", label: "They opted out" }).text).toBe("They asked us to stop texting");
});

test("a live offer with nothing coming, or running late, needs you; one with a date ahead, a deal or our pass doesn't", () => {
  const needs = (next, over = {}) => placeOf(out({ nextFollowUp: next, ...over }), ctx) === "needs";
  expect(needs({ kind: "none", at: null, reason: "the nudges ran out" })).toBe(true);
  expect(needs({ kind: "promise", who: "you", at: ago(0) })).toBe(true);
  expect(needs({ kind: "checkin_due", who: "you", at: ago(1) })).toBe(true);
  expect(needs({ kind: "verify_nudge", at: ago(1) })).toBe(true);
  expect(needs({ kind: "offer_nudge", who: "machine", at: ago(2) })).toBe(true);
  expect(needs({ kind: "promise", who: "you", at: inDays(4) })).toBe(false);
  expect(needs({ kind: "offer_nudge", who: "machine", at: inDays(2) })).toBe(false);
  expect(needs({ kind: "we_passed", at: null }, { status: "we_passed" })).toBe(false);
  expect(needs({ kind: "none", at: null }, { supersededBy: { id: "y" } })).toBe(false);
  expect(needs({ kind: "deal", at: null }, { deal: { stage: "under_contract" } })).toBe(false);
  expect(askOf(out({ nextFollowUp: { kind: "none", at: null, reason: "the nudges ran out" } }), ctx).why).toContain("the nudges ran out");
});

test("a letter that didn't go says why, in our words, with the button that fixes it", () => {
  const failed = askOf(out({ sends: went(1, false) }), ctx);
  expect(failed).toMatchObject({ label: "Send", action: "send" });
  expect(failed.why).toContain("the last send failed");
  // One channel failing while the other worked is not a failed offer.
  expect(askOf(out({ sends: [{ ts: ago(1), channels: ["sms", "email"], results: { sms: { ok: true }, email: { ok: false } } }] }), ctx)).toBe(null);
  const held = askOf(out({ sends: [], floatSentAt: ago(3), paperHeld: { at: ago(1), reason: "we texted 98K on 2026-12-01 after this offer's $234,250.00 — re-quote it, or send it yourself" } }), ctx);
  expect(held).toMatchObject({ label: "Fix price", action: "open", why: "Letter on hold: we texted $98K, but this offer says $234,250" });
});

test("a countered offer says what they want", () => {
  expect(theirNumber(out({ status: "countered", counter: { amount: 655000 } }))).toBe(655000);
  expect(theirNumber(out({ counter: { amount: 655000 } }))).toBe(0);
  expect(theirNumber(out({ status: "countered" }))).toBe(0);
});

/* ---------- who needs you (DAY-1: nothing waiting on a person is missing) ---------- */

test("every Needs Matt item and every held reply is on the list once, with an offer or without", () => {
  const book = [
    out({ id: "elm", contactId: "a", address: "12 Elm St, Kent, WA" }), out({ id: "oak", contactId: "a", address: "4 Oak Ave, Kent, WA" }),
    row({ id: "birch", contactId: "b", status: "draft", cashAmount: 0, address: "1 Birch Ln, Kent, WA" }),
    out({ id: "fir", contactId: "c", address: "3 Fir St, Kent, WA" }),
    out({ id: "pine", contactId: "d", address: "9 Pine Rd, Kent, WA" }), out({ id: "ash", contactId: "d", address: "8 Ash Ct, Kent, WA" }),
    out({ id: "live-deal", contactId: "e", status: "accepted", deal: { stage: "under_contract" } }),
  ];
  const needs = [
    { contactId: "a", kind: "yes", offerId: "oak", why: "They said yes on 4 Oak Ave", name: "Agent A" },          // on its offer
    { contactId: "b", kind: "price", offerId: null, why: "Price it", name: "Agent B" },                             // their only open house
    { contactId: "no-offer", kind: "price", offerId: null, why: "Price it on 77 New St: the agent has waited 6 days for our number", address: "77 New St, Kent, WA", name: "Agent F" },
    { contactId: "e", kind: "paper", offerId: "live-deal", why: "Paperwork to sign", name: "Agent E" },             // the Deals page's
  ];
  const held = [
    { draftId: "r1", contactId: "c", name: "Agent C", address: null, at: ago(1), text: "Is it still available?" },
    { draftId: "r2", contactId: "d", name: "Agent D", address: null, at: ago(2), text: "Which one?" },               // two houses: can't tell
    { draftId: "r3", contactId: "stranger", name: "Agent G", address: null, at: ago(3), text: "Do you buy land?" },
    { draftId: "r4", contactId: "a", name: "Agent A", address: "4 Oak Ave, Kent, WA", at: ago(1), text: "Yes" },    // already there
  ];
  const { rows, people } = placed(book, needs, held);
  const onRows = rows.filter((o) => placeOf(o, ctx) === "needs").map((o) => o.id);
  expect(onRows.sort()).toEqual(["birch", "fir", "oak"]);
  expect(people.map((p) => p.contactId).sort()).toEqual(["d", "no-offer", "stranger"]);
  expect(people.find((p) => p.contactId === "d")).toMatchObject({ houses: 2, ask: { label: "Reply", why: "They wrote: “Which one?”" } });
  expect(people.find((p) => p.contactId === "no-offer")).toMatchObject({ address: "77 New St, Kent, WA", houses: 0, ask: { label: "Price it", action: "price" } });
  // Nobody twice, and nobody missing but the live deal.
  const who = [...rows.filter((o) => o.needsMatt || o.heldReply).map((o) => o.contactId), ...people.map((p) => p.contactId)];
  expect(who.sort()).toEqual(["a", "b", "c", "d", "no-offer", "stranger"]);
});

test("an item goes on its house's current offer when a newer one replaced the one it names", () => {
  const rows = [out({ id: "old", contactId: "b", supersededBy: { id: "new" } }), out({ id: "new", contactId: "b" })];
  const { rows: marked, people } = needsYou(rows, [{ contactId: "b", kind: "paper", offerId: "old", why: "They asked for proof of funds" }], []);
  expect(marked.filter((o) => o.needsMatt).map((o) => o.id)).toEqual(["new"]);
  expect(people).toEqual([]);
  expect(needsYou(rows, [], []).rows).toBe(rows);
});

test("a held reply the list hasn't caught up with still shows, once for the agent, not on each of their houses", () => {
  const owed = { kind: "reply_owed", who: "you", at: ago(1) };
  const { rows, people } = placed([
    out({ id: "one", contactId: "a", address: "12 Elm St, Kent, WA", nextFollowUp: owed }), out({ id: "two", contactId: "a", address: "4 Oak Ave, Kent, WA", nextFollowUp: owed }),
    out({ id: "three", contactId: "b", nextFollowUp: owed }),
  ]);
  expect(people.map((p) => p.contactId)).toEqual(["a"]);
  expect(rows.filter((o) => o.heldReply).map((o) => o.id)).toEqual(["three"]);
  expect(nextStep(rows.find((o) => o.id === "one"), ctx).text).toBe("Waiting on your reply to them");
});

test("an agent who already has our number is owed an answer, not a price", () => {
  const { rows } = placed([out({ id: "named", contactId: "a", address: "12 Elm St, Kent, WA" })], [{ contactId: "a", kind: "price", offerId: "named", why: "They named 600K on 12 Elm St: price it or pass", passAt: inDays(2) }]);
  expect(nextStep(rows[0], ctx)).toMatchObject({ label: "Reply", action: "reply", why: "They named 600K", passes: "" });
});

// 2026-12-16 review: a sent house read "Passes automatically soon" and sat
// above people who had waited longer. The clock only passes a draft nothing
// went out on and nobody started pricing (ghl-broker/needs-matt.js passUnpriced).
test("only an unsent, unpriced draft says it passes by itself; an offer that went out waits its turn", () => {
  const due = { kind: "price", why: "They named 600K", at: ago(2), passAt: ago(1) };
  const { rows } = placed([
    out({ id: "went-out", contactId: "a", address: "12 Elm St, Kent, WA" }),
    out({ id: "texted", contactId: "b", address: "4 Oak Ave, Kent, WA", status: "new", sends: [], floatSentAt: ago(3) }),
    row({ id: "priced-draft", contactId: "c", status: "draft", address: "1 Birch Ln, Kent, WA" }),
    row({ id: "unpriced-draft", contactId: "d", status: "draft", cashAmount: 0, address: "3 Fir St, Kent, WA" }),
    out({ id: "waited-longer", contactId: "e", address: "9 Pine Rd, Kent, WA" }),
  ], [
    { ...due, contactId: "a", offerId: "went-out" }, { ...due, contactId: "b", offerId: "texted" },
    { ...due, contactId: "c", offerId: "priced-draft" }, { ...due, contactId: "d", offerId: "unpriced-draft" },
    { contactId: "e", kind: "paper", offerId: "waited-longer", why: "They asked for proof of funds", at: ago(15) },
    { ...due, contactId: "f", offerId: "not-in-the-book", address: "77 New St, Kent, WA" },
  ]);
  const step = (id) => nextStep(rows.find((o) => o.id === id), ctx);
  for (const id of ["went-out", "texted", "priced-draft"]) {
    expect(step(id).passes, id).toBe("");
    expect(askOf(rows.find((o) => o.id === id), ctx).passAt, id).toBe(null);
  }
  expect(step("unpriced-draft").passes).toBe("Passes automatically soon");
  const order = rows.filter((o) => placeOf(o, ctx) === "needs").sort(orderOf("needs", ctx)).map((o) => o.id);
  expect(order[0]).toBe("unpriced-draft");
  expect(order.indexOf("waited-longer")).toBeLessThan(order.indexOf("went-out"));
  // A line about no offer in the book can't say what the clock will do.
  const { people } = placed([], [{ ...due, contactId: "f", offerId: "not-in-the-book", address: "77 New St, Kent, WA" }]);
  expect(people[0].ask.passAt).toBe(null);
});

// 2026-12-16: a fresh "they're writing it up" sat 24th of 38, under every older question.
test("Needs you reads anyone who said yes first, then a house passing within a day, then whoever has waited longest, then our own loose ends", () => {
  const need = (kind, waited, more = {}) => ({ needsMatt: { kind, at: ago(waited), landedAt: ago(0), why: "x", ...more } });
  const rows = [
    out({ id: "question", ...need("paper", 5) }), out({ id: "our-own", nextFollowUp: { kind: "none", at: null } }),
    row({ id: "unpriced", status: "draft", cashAmount: 0, ...need("price", 9, { passAt: inDays(1.2) }) }),
    row({ id: "passes-today", status: "draft", cashAmount: 0, ...need("price", 3, { passAt: inDays(0.4) }) }), row({ id: "passes-now", status: "draft", cashAmount: 0, ...need("price", 2, { passAt: inDays(0.1) }) }),
    out({ id: "held", heldReply: { contactId: "q", at: ago(1), text: "When can you close?" } }),
    out({ id: "yes-today", ...need("yes", 0, { reason: "writing_up" }) }), out({ id: "yes-before", ...need("yes", 1, { reason: "approve" }) }),
    out({ id: "accepted", status: "accepted", statusAt: ago(2) }),
    // Their question is held, and they've already agreed our price.
    out({ id: "agreed", agreed: { amount: 300000, at: ago(1), via: "acceptance" }, heldReply: { contactId: "r", at: ago(0.5), text: "What's next?" } }),
  ];
  const want = ["accepted", "yes-before", "agreed", "yes-today", "passes-now", "passes-today", "unpriced", "question", "held", "our-own"];
  expect([...rows].sort(orderOf("needs", ctx)).map((o) => o.id)).toEqual(want);
  expect([...rows].sort((a, b) => byNeed(askOf(a, ctx), askOf(b, ctx))).map((o) => o.id)).toEqual(want);
  expect(TABS[0].hint).toMatch(/said yes is first/);
});

test("Not sent yet and Done read newest first; Active reads hot, countered, then the soonest step", () => {
  const ids = (tab, list) => list.slice().sort(orderOf(tab, ctx)).map((o) => o.id);
  expect(ids("notsent", [row({ id: "old", status: "draft", createdAt: ago(9) }), row({ id: "repriced", status: "new", createdAt: ago(30), requotes: [{ ts: ago(1) }] }), row({ id: "mid", status: "draft", createdAt: ago(4) })])).toEqual(["repriced", "mid", "old"]);
  expect(ids("done", [row({ id: "before", status: "passed", statusAt: ago(5) }), row({ id: "today", status: "we_passed", statusAt: ago(0) })])).toEqual(["today", "before"]);
  const at = (d) => ({ nextFollowUp: { who: "machine", kind: "offer_nudge", at: inDays(d) } });
  expect(ids("active", [out({ id: "late", ...at(5) }), out({ id: "soon", ...at(1) }), out({ id: "counter", status: "countered", ...at(9) }), out({ id: "hot", hot: { at: ago(1), by: "operator" }, ...at(8) })])).toEqual(["hot", "counter", "soon", "late"]);
});

/* ---------- the header's Offers chip ---------- */

// 2026-12-16 review: the chip froze at the number Offers last reported, so a
// yes that came in while you were on Deals or in the editor didn't move it.
test("the Offers chip is the Needs you count, and moves with the list and what you did on any page", () => {
  const readAt = ago(0.01);
  const book = [
    out({ id: "elm", contactId: "a", address: "12 Elm St, Kent, WA" }),
    row({ id: "birch", contactId: "b", status: "draft", cashAmount: 0, address: "1 Birch Ln, Kent, WA" }),
    out({ id: "stuck", contactId: "c", nextFollowUp: { kind: "none", at: null } }),   // the lists don't know this one
    out({ id: "fir", contactId: "d", address: "3 Fir St, Kent, WA" }),
    row({ id: "lot", contactId: "e", status: "draft", cashAmount: 0, lane: "luxury" }),
  ];
  const needs = [
    { contactId: "a", kind: "paper", offerId: "elm", why: "They asked for proof of funds", at: ago(2), readAt },
    { contactId: "b", kind: "price", offerId: "birch", why: "Price it", at: ago(1), readAt },
    { contactId: "no-offer", kind: "price", why: "Price it on 77 New St", address: "77 New St, Kent, WA", readAt },
  ];
  const held = [{ draftId: "r1", contactId: "d", address: null, at: ago(1), text: "Is it still available?" }];
  const only = (o) => o.lane !== "luxury";
  const count = (list = needs, more = {}) => offersNeedCount(book, list, held, { only, now: NOW, ...more });
  // What Offers → Needs you lists: rows plus lines about no single offer.
  const { rows, people } = needsYou(annotateCurrent(book.filter(only)), needs, held, { now: NOW });
  expect(count()).toBe(rows.filter((o) => placeOf(o, ctx) === "needs").length + people.length);
  expect(count()).toBe(5);
  // A new yes read by the poll, wherever you are.
  expect(count([...needs, { contactId: "f", kind: "yes", why: "They said yes", readAt }])).toBe(6);
  // You answered the agent with the held reply, from any page.
  expect(count(needs, { replied: new Map([["d", { at: NOW - 1000, sent: true }]]) })).toBe(4);
  // You sent our number on the house they were waiting on (the editor's save patches the book).
  const sentNow = book.map((o) => (o.id === "birch" ? { ...o, status: "sent", cashAmount: 300000, sends: [{ ts: new Date(NOW - 1000).toISOString(), results: { sms: { ok: true } } }] } : o));
  expect(offersNeedCount(sentNow, needs, held, { only, now: NOW })).toBe(4);
  expect(offersNeedCount(null, needs, held, { only, now: NOW })).toBe(null);
});

/* ---------- what you just did ---------- */

test("a row you just answered leaves Needs you at once, and comes back only if the list still has it later", () => {
  const readAt = ago(0.005);   // seven minutes ago
  const book = [out({ id: "asks", contactId: "a" }), out({ id: "waits", contactId: "b" }), row({ id: "unpriced", contactId: "c", status: "draft", cashAmount: 0 })];
  const needs = [
    { contactId: "a", kind: "paper", offerId: "asks", why: "They asked for proof of funds", at: ago(1), readAt },
    { contactId: "c", kind: "price", offerId: "unpriced", why: "Price it", at: ago(1), readAt },
  ];
  const held = [{ draftId: "d", contactId: "b", address: null, at: ago(1), text: "Which house?" }];
  const left = (replied, now = NOW, list = needs) => needsYou(annotateCurrent(book), list, held, { replied: new Map(replied), now }).rows.filter((o) => o.needsMatt || o.heldReply).map((o) => o.id);
  expect(left([])).toEqual(["asks", "waits", "unpriced"]);
  expect(left([["a", { at: NOW, sent: true }]])).toEqual(["waits", "unpriced"]);
  expect(left([["b", { at: NOW, sent: true }]])).toEqual(["asks", "unpriced"]);
  // Binning the bot's words answers the held reply, not what they asked for.
  expect(left([["a", { at: NOW, sent: false }], ["b", { at: NOW, sent: false }]])).toEqual(["asks", "unpriced"]);
  // A text isn't a price: they're still waiting for our number.
  expect(left([["c", { at: NOW, sent: true }]])).toEqual(["asks", "waits", "unpriced"]);
  // The list was read again after the reply and still has them: believe it.
  const later = NOW + 20 * 60000;
  expect(left([["a", { at: NOW, sent: true }]], later, needs.map((n) => ({ ...n, readAt: new Date(later).toISOString() })))).toContain("asks");
});

test("approving the number, sending it or closing the house settles its line at once; a text doesn't approve a number", () => {
  const readAt = ago(0.005), now = new Date(NOW).toISOString();
  const approve = { kind: "yes", reason: "approve", readAt };
  const agreed = out({ agreed: { amount: 300000, at: ago(1), via: "acceptance" } });
  expect(doneSince(approve, agreed, { at: NOW, sent: true }, NOW)).toBe(false);
  expect(doneSince(approve, { ...agreed, approved: { amount: 300000, at: now, by: "operator" } }, null, NOW)).toBe(true);
  const price = { kind: "price", readAt };
  expect(doneSince(price, row({ status: "new" }), null, NOW)).toBe(false);
  expect(doneSince(price, out({ sends: [{ ts: now, channels: ["sms"], results: { sms: { ok: true } } }] }), null, NOW)).toBe(true);
  expect(doneSince(price, row({ status: "we_passed", statusAt: now }), null, NOW)).toBe(true);
  expect(doneSince(price, row({ status: "we_passed", statusAt: ago(3) }), null, NOW)).toBe(false);
});

test("a held reply says what they wrote and, in plain words, why ours didn't go", () => {
  const { rows } = placed([out({ id: "h", contactId: "a" })], [], [{ draftId: "d", contactId: "a", address: null, at: ago(1), text: "Which house?", reason: "asked if this is a bot" }]);
  const step = nextStep(rows[0], ctx);
  expect(step.why).toBe("They wrote: “Which house?”");
  expect(step.note).toBe("The bot wrote a reply but didn't send it: they asked if they're talking to a bot.");
  expect(step.title).toBe("asked if this is a bot");
});

/* ---------- small things ---------- */

test("the date reads in days, Pacific, and a late one says it's late", () => {
  expect(whenText(inDays(0.1), NOW)).toBe("Today");
  expect(whenText(inDays(1), NOW)).toBe("Tomorrow");
  expect(whenText(inDays(2), NOW)).toBe("Thu");
  expect(whenText(inDays(10), NOW)).toBe("Dec 25");
  expect(whenText(ago(3), NOW)).toBe("Overdue 3d");
});

test("search finds a house by street, person, day or price, and a replaced one too", () => {
  const o = row({ address: "12 Elm St, Kent, WA", contactName: "Dana Rowe", cashAmount: 385000.4, createdAt: "2026-12-01T18:00:00Z", supersededBy: { id: "x" } });
  for (const q of ["elm", "DANA", "2026-12-01", "$385,000", "385000", ""]) expect(matches(o, q), q).toBe(true);
  for (const q of ["oak", "held", "12345"]) expect(matches(o, q), q).toBe(false);
});

test("a number we only texted counts as out: they have it", () => {
  expect(numberOut(row({ status: "new", floatSentAt: ago(1) }))).toBe(true);
  expect(numberOut(row({ status: "new" }))).toBe(false);
  expect(numberOut(row({ status: "draft", floatSentAt: ago(1) }))).toBe(false);
});

// 2026-12-16 walk (W1): an agent whose earlier answer from us never reached
// them sent a new house. The old item went on the new house, which read
// "Call or reply" and never showed Price it.
test("an agent's older item doesn't hide Price it on a house they sent after it", () => {
  const bare = { autoUnderwrite: { jobId: "j9", draftOnly: true, held: ["ready for your comps — you price it"], message: "3 bed, needs a roof" } };
  const book = [
    row({ id: "old", contactId: "a", status: "we_passed", address: "12 Elm St, Kent, WA", createdAt: ago(20) }),
    row({ id: "new-house", contactId: "a", status: "draft", cashAmount: 0, address: "4 Oak Ave, Kent, WA", createdAt: ago(0.2), ...bare }),
  ];
  const undelivered = { contactId: "a", kind: "paper", rowKind: "undelivered", offerId: null, address: null, why: "Your answer didn't reach them (the carrier blocked it): call or email", at: ago(1), name: "Agent A" };
  const { rows, people } = placed(book, [undelivered]);
  const house = rows.find((o) => o.id === "new-house");
  expect(house.needsMatt).toBeUndefined();
  expect(statusWord(house, ctx).label).toBe("Needs a price");
  expect(nextStep(house, ctx)).toMatchObject({ label: "Price it", action: "price" });
  // The call is still asked for, once, on its own line.
  expect(people).toHaveLength(1);
  expect(people[0]).toMatchObject({ contactId: "a", ask: { label: "Call or reply" } });
  // A price item with no house named still goes on the one waiting for our number.
  const priced = placed(book, [{ ...undelivered, kind: "price", rowKind: "price_it", why: "Price it: the agent has waited 5 hours for our number" }]);
  expect(priced.rows.find((o) => o.id === "new-house").needsMatt).toBeTruthy();
  expect(priced.people).toEqual([]);
});

// Same walk: with nothing else open for that agent, the new house sat under
// Not sent yet until the Needs Matt list was read again (every 15 minutes),
// and not at all while the agent had another item on it.
test("a house an agent sent us waits in Needs you for its price, even before the list names it", () => {
  const bare = { autoUnderwrite: { jobId: "j9", draftOnly: true, held: ["ready for your comps — you price it"] } };
  const sent = row({ id: "sent-house", status: "draft", cashAmount: 0, createdAt: ago(0.1), ...bare });
  expect(placeOf(sent, ctx)).toBe("needs");
  expect(nextStep(sent, ctx)).toMatchObject({ label: "Price it", action: "price" });
  expect(askOf(sent, ctx).why).toMatch(/sent us this house/i);
  // One you started yourself, or one you've priced, is yours to finish: Not sent yet.
  expect(placeOf(row({ status: "draft", cashAmount: 0 }), ctx)).toBe("notsent");
  expect(placeOf({ ...sent, cashAmount: 250000, approved: { amount: 250000, at: ago(0), by: "operator" } }, ctx)).toBe("notsent");
  // Passed on, or untouched for two weeks: not on Needs you.
  expect(placeOf({ ...sent, status: "we_passed" }, ctx)).toBe("done");
  expect(placeOf({ ...sent, createdAt: ago(30), updatedAt: ago(30) }, ctx)).toBe("notsent");
});

// 2026-12-16 round 3 walk W5: Send makes the letter first; closed without sending, the float timer texts
// our number by itself (the same on origin/main). With sending off on the server, or our number not on the
// list that sends itself, that text waits for you — the server marks the row (offers-list.js markFloatWaits)
// and the row says so, as Automation does, instead of "texts our number today".
test("a priced offer nobody sent says the bot's number text waits for you when it can't go by itself", () => {
  const priced = (next) => row({ status: "new", pdfUrl: "x.pdf", approved: { amount: 300000, at: ago(0.1), by: "publish" }, ...AI,
    nextFollowUp: { who: "machine", kind: "float", label: "Float our number", at: inDays(0.05), ...next } });
  expect(nextStep(priced({}), ctx)).toMatchObject({ who: "auto", text: "Automatic · texts our number today" });
  // Written and waiting for you: Send stays yours (2026-12-16 walk, N2).
  expect(nextStep(priced({ waits: "drafts" }), ctx)).toMatchObject({ who: "you", label: "Send", why: "Not sent. The bot writes our number in a text today, and that text waits for you to send it." });
  // Nothing is written at all: Send is yours.
  expect(nextStep(priced({ waits: "off" }), ctx)).toMatchObject({ who: "you", label: "Send" });
});

// 2026-12-16 walk (N1): an agent's answer from us never reached them, and that
// item named no house. They sent a new house, we priced it, and the item moved
// onto it. When they countered on it, the row and the open offer kept "Call or
// reply" and the old reason, the counter didn't show, and the bot's held
// answer to it was dropped.
test("an older item that names no house never hides a counter, a held reply or a yes on a house of theirs, and still shows on its own line", () => {
  const old = row({ id: "old", contactId: "a", status: "we_passed", address: "12 Elm St, Kent, WA", createdAt: ago(20) });
  const priced = row({ id: "new-house", contactId: "a", status: "draft", cashAmount: 320000, address: "4 Oak Ave, Kent, WA", createdAt: ago(0.5) });
  const undelivered = { contactId: "a", kind: "paper", rowKind: "undelivered", offerId: null, address: null, why: "Your answer didn't reach them (the carrier blocked it): call or email", at: ago(1), name: "Agent A" };
  const counter = { draftId: "r1", contactId: "a", name: "Agent A", address: "4 Oak Ave, Kent, WA", at: ago(0.1), text: "Seller would do 380 on Oak.", reason: "their 380K vs our unsent 320K on 4 Oak Ave: float ours or pass" };

  // Before the counter, the call goes on their one priced house, as it always has.
  const before = placed([old, priced], [undelivered]);
  expect(before.rows.find((o) => o.id === "new-house").needsMatt).toBeTruthy();
  expect(before.people).toEqual([]);

  // The counter is on its house, with Reply and their words; the call is a line of its own.
  const after = placed([old, priced], [undelivered], [counter]);
  const house = after.rows.find((o) => o.id === "new-house");
  expect(house.needsMatt).toBeUndefined();
  expect(house.heldReply).toBe(counter);
  expect(nextStep(house, ctx)).toMatchObject({ who: "you", label: "Reply", action: "reply", why: "They wrote: “Seller would do 380 on Oak.”" });
  expect(after.people).toHaveLength(1);
  expect(after.people[0]).toMatchObject({ contactId: "a", ask: { label: "Call or reply", why: "Your answer didn't reach them (the carrier blocked it): call or email" } });
  expect(offersNeedCount([old, priced], [undelivered], [counter], { now: NOW })).toBe(2);

  // A held reply that names no house goes on their one open house the same way.
  const bare = placed([old, priced], [undelivered], [{ ...counter, address: null }]);
  expect(bare.rows.find((o) => o.id === "new-house").heldReply).toBeTruthy();
  expect(bare.people.map((p) => p.ask.label)).toEqual(["Call or reply"]);

  // A held reply on one house of an agent with several still shows beside their call.
  const oak2 = out({ id: "oak2", contactId: "a", address: "9 Pine Rd, Kent, WA" });
  const several = placed([old, priced, oak2], [undelivered], [counter]);
  expect(several.rows.find((o) => o.id === "new-house").heldReply).toBe(counter);
  expect(several.people.map((p) => p.ask.label)).toEqual(["Call or reply"]);

  // A yes on their house keeps Mark under contract; the call is its own line.
  const yes = out({ id: "yes-house", contactId: "a", address: "4 Oak Ave, Kent, WA", status: "accepted", statusAt: ago(0.2) });
  const withYes = placed([old, yes], [undelivered]);
  expect(withYes.rows.find((o) => o.id === "yes-house").needsMatt).toBeUndefined();
  expect(nextStep(withYes.rows.find((o) => o.id === "yes-house"), ctx)).toMatchObject({ label: "Mark under contract", action: "deal" });
  expect(withYes.people.map((p) => p.ask.label)).toEqual(["Call or reply"]);

  // The item is the held reply itself: one line says both, as before.
  const sameDraft = { ...undelivered, rowKind: "draft_waiting", reason: "held_reply", why: "Their text is held for you: counter is a person's call" };
  const one = placed([old, priced], [sameDraft], [{ ...counter, address: null }]);
  expect(one.rows.find((o) => o.id === "new-house").needsMatt).toBeTruthy();
  expect(one.rows.find((o) => o.id === "new-house").heldReply).toBeUndefined();
  expect(one.people).toEqual([]);
});

// 2026-12-16 walk (N2): a house priced by hand, its send window closed without
// sending, read "Priced · Automatic · writes our number tomorrow, waits for
// you" with no button: Automatic and waits for you at once, and nothing to press.
test("a priced house nobody sent whose number text would wait for you keeps its button, and says plainly what happens", () => {
  const float = { who: "machine", kind: "float", label: "Float our number", at: inDays(1), waits: "drafts", waitsWhy: "sending is off" };
  // Published with no letter yet: the form makes it.
  const byHand = nextStep(row({ status: "new", cashAmount: 300000, pdfUrl: null, nextFollowUp: float }), ctx);
  expect(byHand).toMatchObject({ who: "you", label: "Review and send", action: "price" });
  expect(byHand.why).toBe("Not sent. The bot writes our number in a text tomorrow, and that text waits for you to send it.");
  expect(byHand.why).not.toMatch(/Automatic/);
  // With its letter, the button is Send, as on any priced row: it opens the send window you closed.
  const written = nextStep(row({ status: "new", pdfUrl: "x.pdf", approved: { amount: 300000, at: ago(0.1), by: "operator" }, nextFollowUp: { ...float, at: inDays(0.05) } }), ctx);
  expect(written).toMatchObject({ who: "you", label: "Send", action: "send", why: "Not sent. The bot writes our number in a text today, and that text waits for you to send it." });
  expect(nextStep(row({ status: "new", cashAmount: 300000, pdfUrl: null, nextFollowUp: { ...float, at: inDays(3) } }), ctx).why).toBe("Not sent. The bot writes our number in a text on Fri, and that text waits for you to send it.");
  // The bot's own text that goes by itself is still Automatic.
  expect(nextStep(row({ status: "new", nextFollowUp: { ...float, waits: undefined } }), ctx)).toMatchObject({ who: "auto", text: "Automatic · texts our number tomorrow" });
});

// 2026-12-17, Matt: the four tabs put hot offers in with every sent one, or on
// Needs you, so there was no one place to see the deals we're negotiating.
test("the offers we're negotiating, hot or countered, are on one Negotiating tab, the ones that need a reply included", () => {
  expect(TABS.map((t) => t.key)).toEqual(["needs", "negotiating", "notsent", "active", "done"]);
  expect(TABS.find((t) => t.key === "negotiating").label).toBe("Negotiating");
  const hot = out({ id: "hot", hot: { at: ago(1), by: "operator" } });
  const countered = out({ id: "countered", status: "countered", counter: { amount: 340000 } });
  // Hot, and a reply waits on you: on Needs you, and still on Negotiating, with its button.
  const hotStuck = out({ id: "hot-stuck", hot: { at: ago(2), by: "operator" }, nextFollowUp: { kind: "none", at: null } });
  const sent = out({ id: "sent" });
  const passed = row({ id: "passed", status: "passed", hot: { at: ago(1), by: "operator" } });
  const deal = out({ id: "deal", status: "accepted", hot: { at: ago(1), by: "operator" }, deal: { stage: "under_contract" } });
  const draftHot = row({ id: "draft-hot", status: "draft", hot: { at: ago(1), by: "operator" } });
  const is = (o) => negotiating(o);
  expect([hot, countered, hotStuck].every(is)).toBe(true);
  expect([sent, passed, deal, draftHot].some(is)).toBe(false);
  expect(placeOf(hotStuck, ctx)).toBe("needs");
  expect(nextStep(hotStuck, ctx).who).toBe("you");
  expect(placeOf(hot, ctx)).toBe("negotiating");
  expect(placeOf(countered, ctx)).toBe("negotiating");
});

test("Negotiating reads hot first, then countered, the newest news first in each", () => {
  const order = orderOf("negotiating", ctx);
  const rows = [
    out({ id: "counter-old", status: "countered", statusAt: ago(9) }),
    out({ id: "hot-old", hot: { at: ago(6), by: "operator" } }),
    out({ id: "counter-new", status: "countered", statusAt: ago(1) }),
    out({ id: "hot-new", hot: { at: ago(1), by: "operator" } }),
  ];
  expect(rows.slice().sort(order).map((o) => o.id)).toEqual(["hot-new", "hot-old", "counter-new", "counter-old"]);
});
