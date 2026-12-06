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
