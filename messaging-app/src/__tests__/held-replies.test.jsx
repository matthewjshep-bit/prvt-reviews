// held-replies.test.jsx — Autopilot → Advanced says how many replies are
// held, not how many fit in the outbox list (audit 2026-12-05, UX-12: the
// list stops at 50 a status, and the line counted the list).
import { test, expect } from "vitest";
import { heldReplies, historyKpis } from "../ConversationAi.jsx";

test("Autopilot counts every held reply, not the fifty the list carries", () => {
  const list = [...Array(50).fill({ status: "draft" }), ...Array(3).fill({ status: "scheduled" })];
  expect(heldReplies({ drafts: list, counts: { draft: 120, scheduled: 3 } })).toEqual({ held: 120, scheduled: 3 });
  // An older broker with no counts: the list, as before.
  expect(heldReplies({ drafts: list })).toEqual({ held: 50, scheduled: 3 });
});

test("the history tile that counts self-sending replies is not called held replies", () => {
  // t.pending counts draft, scheduled and sending; the line above calls only
  // the drafts "held". The tile says what it counts.
  const tiles = historyKpis({ totals: { pending: 7 }, days: 30 });
  const tile = tiles.find((k) => k.value === 7);
  expect(tile.label).toBe("Not sent yet · 30d");
  expect(tiles.some((k) => /held/i.test(k.label))).toBe(false);
});

// 2026-12-10 audit UX10-F2: 930 held drafts, most of them texts the machine
// started, read as "held replies — the nightly check sends, closes or hands
// each one to GHL". Then the fix said every one "waits for you", which was
// not true either: the nightly check closes quiet held replies and, loose,
// may send a holding reply; the lot finder schedules a held first text once
// its words read clean. Each kind is told what happens to it.
test("the held line tells a person's held replies from the machine's held texts, and says what happens to each", async () => {
  const { heldWords } = await import("../ConversationAi.jsx");
  const n = heldReplies({ counts: { draft: 930, scheduled: 415 }, held: { replies: 12, machine: 918, groups: [{ label: "lot owner first texts", reason: "reads like a machine: a greeting with no name", n: 48 }] } });
  expect(n).toMatchObject({ held: 930, replies: 12, machine: 918 });
  expect(heldWords(n)).toBe("12 replies are held. The nightly check may close one with nothing to answer, or send a safe one. The rest wait for you."
    + " 918 texts the app started are held (48 lot owner first texts: reads like a machine: a greeting with no name). They wait for your Send, unless the app rewrites and schedules one."
    + " 415 are set to send themselves.");
  // Only machine texts: no word about the nightly check.
  expect(heldWords({ held: 3, replies: 0, machine: 3 })).toBe("3 texts the app started are held. They wait for your Send, unless the app rewrites and schedules one.");
  expect(heldWords({ held: 0, scheduled: 1 })).toBe("No held drafts: every text to us has been answered or is being drafted. 1 is set to send itself.");
  // An older broker with only the total: no split, and no promise that each one waits.
  const old = heldWords(heldReplies({ counts: { draft: 5, scheduled: 0 } }));
  expect(old).toBe("5 drafts are held. The nightly check may close or send a held reply, and the app may reschedule a text of its own. The rest wait for you.");
  expect(old).not.toMatch(/each waits/);
});
