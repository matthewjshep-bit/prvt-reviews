// offer-place.test.jsx — which tab an offer is in, its one status word, its
// one next step, and who needs a person (offer-place.js). Names invented.
import { test, expect } from "vitest";
import { annotateCurrent } from "@shared/current-offer.js";
import { ALL, TABS, askOf, isRecent, matches, needsYou, nextStep, numberOut, orderOf, placeOf, statusWord, tabFromKey, theirNumber, whenText, byNeed } from "../offer-place.js";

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
  expect(inTab("active")).toEqual(["sent", "texted", "countered", "hot"]);
  expect(inTab("done")).toEqual(["they-passed", "we-passed", "gone", "quiet"]);
  // Each has a status word, and everything still open says what's next.
  for (const o of book) {
    expect(statusWord(o, ctx).label, o.id).toBeTruthy();
    if (["needs", "notsent"].includes(place[o.id])) expect(nextStep(o, ctx)?.label, o.id).toBeTruthy();
    if (place[o.id] === "active") expect(nextStep(o, ctx).who, o.id).toBe("auto");
    if (place[o.id] === "done") expect(nextStep(o, ctx), o.id).toBe(null);
  }
});

test("a link to one of the twenty old filters opens the tab those rows are in now", () => {
  for (const t of TABS) expect(tabFromKey(t.key)).toEqual({ tab: t.key, older: false });
  const now = (k) => tabFromKey(k).tab;
  for (const k of ["needs-price", "needs-paper", "needs-yes", "focus", "nofollow", "letters"]) expect(now(k), k).toBe("needs");
  for (const k of ["draft", "ai", "olddraft", "filed", "duplicates"]) expect(now(k), k).toBe("notsent");
  for (const k of ["sent", "hot", "countered", "negotiating", "automatic", "accepted"]) expect(now(k), k).toBe("active");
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
  expect(nextStep(rows[0], ctx)).toMatchObject({ label: "Reply", action: "reply", why: "They named 600K", passes: "Passes automatically Thu 10am" });
});

test("Needs you reads the house that passes soonest first, then whoever has waited longest, then our own loose ends", () => {
  const need = (kind, landed, passAt) => ({ needsMatt: { kind, landedAt: ago(landed), passAt, why: "x" } });
  const rows = [
    out({ id: "no-pass-new", ...need("yes", 1) }), out({ id: "our-own", nextFollowUp: { kind: "none", at: null } }),
    row({ id: "passes-later", status: "draft", ...need("price", 2, inDays(1.2)) }), out({ id: "no-pass-old", ...need("paper", 5) }),
    row({ id: "passes-soon", status: "draft", ...need("price", 3, inDays(0.1)) }),
  ];
  const want = ["passes-soon", "passes-later", "no-pass-old", "no-pass-new", "our-own"];
  expect([...rows].sort(orderOf("needs", ctx)).map((o) => o.id)).toEqual(want);
  expect([...rows].sort((a, b) => byNeed(askOf(a, ctx), askOf(b, ctx))).map((o) => o.id)).toEqual(want);
});

test("Not sent yet and Done read newest first; Active reads hot, countered, then the soonest step", () => {
  const ids = (tab, list) => list.slice().sort(orderOf(tab, ctx)).map((o) => o.id);
  expect(ids("notsent", [row({ id: "old", status: "draft", createdAt: ago(9) }), row({ id: "repriced", status: "new", createdAt: ago(30), requotes: [{ ts: ago(1) }] }), row({ id: "mid", status: "draft", createdAt: ago(4) })])).toEqual(["repriced", "mid", "old"]);
  expect(ids("done", [row({ id: "before", status: "passed", statusAt: ago(5) }), row({ id: "today", status: "we_passed", statusAt: ago(0) })])).toEqual(["today", "before"]);
  const at = (d) => ({ nextFollowUp: { who: "machine", kind: "offer_nudge", at: inDays(d) } });
  expect(ids("active", [out({ id: "late", ...at(5) }), out({ id: "soon", ...at(1) }), out({ id: "counter", status: "countered", ...at(9) }), out({ id: "hot", hot: { at: ago(1), by: "operator" }, ...at(8) })])).toEqual(["hot", "counter", "soon", "late"]);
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
