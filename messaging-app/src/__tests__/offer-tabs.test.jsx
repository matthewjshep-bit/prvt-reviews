import { test, expect, vi, beforeAll, afterAll } from "vitest";
import { TABS, SUBS, DRAFT_SUBS, OTHER, ALL_VIEWS, defaultTab, defaultSortFor, tabOf, notSentAge, waitingSince, draftedAt } from "../offer-tabs.js";

const NOW = Date.parse("2026-10-07T18:00:00Z");
// The Draft tab keeps the last 14 days, so the rows are read on NOW's day.
beforeAll(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW); });
afterAll(() => { vi.useRealTimers(); });
const ago = (d) => new Date(NOW - d * 86400000).toISOString();
const row = (extra = {}) => ({ id: Math.random().toString(36).slice(2), address: "1 Main St", cashAmount: 300000, createdAt: ago(3), ...extra });

const ROWS = [
  row({ id: "hot-floated", status: "new", floatSentAt: ago(2), hot: { at: ago(1), by: "operator" } }),
  row({ id: "hot-sent", status: "sent", sends: [{ ts: ago(2) }], realm: { answer: "yes", ts: ago(1) } }),
  row({ id: "unsent", status: "new" }),
  row({ id: "floated", status: "new", floatedAt: ago(5) }),
  row({ id: "sent", status: "sent", sends: [{ ts: ago(2) }] }),
  row({ id: "countered", status: "countered", sends: [{ ts: ago(2) }] }),
  row({ id: "we-passed", status: "we_passed" }),
  row({ id: "no-reply", status: "no_response", sends: [{ ts: ago(20) }] }),
  row({ id: "draft", status: "draft" }),
  row({ id: "deal", status: "accepted", deal: { stage: "under_contract" } }),
  row({ id: "old", status: "new", supersededBy: { id: "unsent", cashAmount: 290000 } }),
];
const ids = (key) => ROWS.filter(ALL_VIEWS.find((t) => t.key === key).test).map((o) => o.id);

// Matt, 2026-10-23: a number the bot texted showed under Sent with a "Not
// sent" pill. Sent is the written offer going out, nothing less.
test("Draft holds held drafts, priced offers, and numbers we only texted — the letter hasn't gone", () => {
  expect(ids("draft")).toEqual(["unsent", "floated", "draft"]);
});

test("Sent holds only the offers whose written letter went out", () => {
  expect(ids("sent")).toEqual(["sent"]);
});

test("Responded holds every answer, one chip each, and no reply after the follow-ups counts as passed", () => {
  expect(ids("responded")).toEqual(["hot-floated", "hot-sent", "countered", "we-passed", "no-reply", "deal"]);
  expect(ids("hot")).toEqual(["hot-floated", "hot-sent"]);
  expect(ids("countered")).toEqual(["countered"]);
  expect(ids("accepted")).toEqual(["deal"]);
  expect(ids("passed")).toEqual(["we-passed", "no-reply"]);
});

test("every current row is in exactly one stage, and a replaced row in none", () => {
  const old = row({ id: "old-draft", status: "draft", createdAt: ago(40) });
  // A draft past 14 days is still in Draft: under its Older chip, not the tab's first list.
  expect(TABS.filter((t) => t.test(old))).toHaveLength(0);
  expect(DRAFT_SUBS.find((s) => s.key === "olddraft").test(old)).toBe(true);
  expect(tabOf("olddraft")).toBe("draft");
  for (const o of ROWS) {
    const n = TABS.filter((t) => t.test(o)).length;
    expect(n, o.id).toBe(o.id === "old" ? 0 : 1);
  }
  const subs = SUBS.flatMap((t) => ROWS.filter(t.test).map((o) => o.id));
  expect(new Set(subs).size).toBe(subs.length);
});

test("a Responded chip lights the Responded tab", () => {
  for (const s of SUBS) expect(tabOf(s.key)).toBe("responded");
  expect(tabOf("draft")).toBe("draft");
  expect(tabOf("all")).toBe("all");
});

test("the tabs read Draft · Sent · Responded; the rest are under Other", () => {
  expect(TABS.map((t) => t.label)).toEqual(["Draft", "Sent", "Responded"]);
  expect(OTHER.map((v) => v.key)).toEqual(["all", "offmarket", "nofollow", "needs"]);
});

test("a number we texted says how long ago it floated; a priced one, how long since we priced it", () => {
  expect(notSentAge(ROWS.find((o) => o.id === "floated"), NOW)).toBe("Floated 5d ago");
  expect(notSentAge(row({ floatSentAt: ago(2) }), NOW)).toBe("Floated 2d ago");
  expect(notSentAge(ROWS.find((o) => o.id === "unsent"), NOW)).toBe("Priced 3d ago");
  expect(notSentAge(row({ createdAt: new Date(NOW - 3600000).toISOString() }), NOW)).toBe("Priced today");
});

test("waiting sorts oldest first by how long it has waited", () => {
  const rows = [row({ id: "a", createdAt: ago(1) }), row({ id: "b", floatedAt: ago(6), createdAt: ago(7) }), row({ id: "c", createdAt: ago(4) })];
  expect([...rows].sort((x, y) => waitingSince(x) - waitingSince(y)).map((o) => o.id)).toEqual(["b", "c", "a"]);
});

test("it opens on Hot, or Draft when nothing is hot", () => {
  expect(defaultTab(ROWS)).toBe("hot");
  expect(defaultTab(ROWS.filter((o) => !o.id.startsWith("hot")))).toBe("draft");
});

// 2026-11-23: Needs you is a filter over the rows, never where the page opens.
test("Needs you shows the current rows on GHL's Needs Matt stage and never opens by itself", () => {
  const rows = [row({ id: "n", status: "sent", sends: [{ ts: ago(2) }], needsMatt: { kind: "yes" } }), row({ id: "x", status: "new" }),
    row({ id: "o", status: "new", needsMatt: { kind: "yes" }, supersededBy: { id: "n" } })];
  expect(rows.filter(OTHER.find((v) => v.key === "needs").test).map((o) => o.id)).toEqual(["n"]);
  expect(defaultTab(rows)).toBe("draft");
});

// Audit 2026-12-10 (UX10-F3): 60 of the 88 drafts were over 30 days old, and
// the tab read oldest first, so the first screen was month-old rows and the
// fresh ones sat under them.
test("drafts older than 14 days no longer bury this week's on the Draft tab", () => {
  const rows = [
    row({ id: "month-old", status: "draft", createdAt: ago(45) }),
    row({ id: "fresh", status: "draft", createdAt: ago(2) }),
    row({ id: "requoted", status: "new", createdAt: ago(30), requotes: [{ ts: ago(1) }] }),
    row({ id: "old-float", status: "new", createdAt: ago(40), floatedAt: ago(20) }),
    row({ id: "edge", status: "draft", createdAt: ago(14) }),
  ];
  const draft = TABS.find((t) => t.key === "draft");
  const older = DRAFT_SUBS.find((s) => s.key === "olddraft");
  expect(rows.filter(draft.test).map((o) => o.id)).toEqual(["fresh", "requoted", "edge"]);
  expect(rows.filter(older.test).map((o) => o.id)).toEqual(["month-old", "old-float"]);
  // Newest first, on the Draft tab and its Older chip alike.
  expect(defaultSortFor("draft")).toEqual({ key: "drafted", dir: "desc" });
  expect(defaultSortFor("olddraft")).toEqual({ key: "drafted", dir: "desc" });
  const order = rows.filter(draft.test).sort((a, b) => draftedAt(b) - draftedAt(a)).map((o) => o.id);
  expect(order).toEqual(["requoted", "fresh", "edge"]);
});

test("a draft on Needs Matt stays on the Draft tab however old it is", () => {
  const stale = row({ id: "stale-need", status: "draft", createdAt: ago(60), needsMatt: { kind: "price" } });
  expect(TABS.find((t) => t.key === "draft").test(stale)).toBe(true);
  expect(DRAFT_SUBS.find((s) => s.key === "olddraft").test(stale)).toBe(false);
});

// AI review was a fourth "price this" list under Other: the machine's drafts
// nobody had acted on, every one of them a Draft row already.
test("the machine's drafts are a chip under Draft, not a separate AI review list", () => {
  const ai = { autoUnderwrite: { at: ago(1) } };
  const rows = [
    row({ id: "ai-draft", status: "draft", ...ai }),
    row({ id: "ai-old", status: "draft", createdAt: ago(40), ...ai }),
    row({ id: "ai-sent", status: "sent", sends: [{ ts: ago(1) }], ...ai }),
    row({ id: "mine", status: "draft" }),
  ];
  expect(OTHER.some((v) => v.key === "ai")).toBe(false);
  const machine = DRAFT_SUBS.find((s) => s.key === "ai");
  expect(machine.parent).toBe("draft");
  expect(rows.filter(machine.test).map((o) => o.id)).toEqual(["ai-draft"]);
  expect(tabOf("ai")).toBe("draft");
  expect(ALL_VIEWS.some((v) => v.key === "ai")).toBe(true);   // an old ?filter=ai link still opens
});

// Review of the 14-day window (2026-12-10): publishing a held draft keeps its
// createdAt and writes no revision, only its status, so a draft made weeks
// ago and priced today read as weeks old and sat under Older.
test("a month-old draft Matt priced today is on the Draft tab, not under Older", () => {
  const priced = row({ id: "priced-today", status: "new", createdAt: ago(30), statusAt: ago(0),
    statusHistory: [{ status: "draft", ts: ago(30) }, { status: "new", ts: ago(0) }] });
  const approved = row({ id: "approved-today", status: "new", createdAt: ago(30), approved: { amount: 300000, at: ago(1), by: "revise" } });
  const draft = TABS.find((t) => t.key === "draft");
  const older = DRAFT_SUBS.find((s) => s.key === "olddraft");
  for (const o of [priced, approved]) {
    expect(draft.test(o), o.id).toBe(true);
    expect(older.test(o), o.id).toBe(false);
  }
  expect(draftedAt(priced)).toBe(NOW);
  // A status that isn't a pricing doesn't make an old row fresh.
  const marked = row({ id: "old-mark", status: "draft", createdAt: ago(30), statusHistory: [{ status: "we_passed", ts: ago(0) }] });
  expect(draftedAt(marked)).toBe(Date.parse(ago(30)));
});

// A row floated 20 days ago and re-quoted yesterday sat at the top of Draft
// reading "Floated 20d ago": the age didn't match the order.
test("a Draft row says when it last moved, the moment its place in the list comes from", () => {
  const requoted = row({ status: "new", createdAt: ago(30), floatedAt: ago(20), requotes: [{ ts: ago(1) }] });
  expect(notSentAge(requoted, NOW)).toBe("Floated 20d ago");
  expect(notSentAge(requoted, NOW, { drafted: true })).toBe("Priced 1d ago");
  const floated = row({ status: "new", createdAt: ago(30), floatedAt: ago(2) });
  expect(notSentAge(floated, NOW, { drafted: true })).toBe("Floated 2d ago");
});
