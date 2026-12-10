// drawer-reply.test.jsx — the contact drawer can answer the person it shows
// (2026-12-10 audit, UX10-F5). The drawer opens from every name and is the
// only place in the app for a lot owner, a Needs Matt item with no offer, or
// a buyer outside a deal; it could read the record but not reply, so each of
// those was a trip to GHL. It now has the work pane's reply box. Names and
// words invented.
import { test, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DrawerReplyBody, DRAWER_REPLY_ID } from "../ContactDrawer.jsx";
import { previewNote } from "../ConversationPanel.jsx";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; vi.restoreAllMocks(); });

test("the contact drawer has a reply box that goes out as you when the bot has nothing drafted", () => {
  const html = renderToStaticMarkup(<DrawerReplyBody contactId="owner-1" name="Robin" data={{ drafts: [], sendsEnabled: false, now: null }} />);
  expect(html).toContain(`id="${DRAWER_REPLY_ID}"`);
  expect(html).toContain("What you type goes out as you");
  expect(html).toContain("sends are off — this previews only");
  expect(html).toContain("Text Robin");
});

test("with the bot's one open draft, the drawer's box is that draft", () => {
  const draft = { id: "d1", contactId: "owner-1", status: "draft", party: "agent", reply: "Happy to send the numbers over today.", createdAt: "2026-12-10T17:00:00Z" };
  const old = { id: "d0", contactId: "owner-1", status: "dismissed", reply: "An old one", createdAt: "2026-12-01T17:00:00Z" };
  const html = renderToStaticMarkup(<DrawerReplyBody contactId="owner-1" name="Robin" data={{ drafts: [old, draft], sendsEnabled: true, now: null }} />);
  expect(html).toContain("drafted by the bot");
  expect(html).toContain("Happy to send the numbers over today.");
  expect(html).not.toContain("An old one");
  expect(html).not.toContain("What you type goes out as you");
});

test("the drawer waits for their open draft before showing a box, and says so when it can't read it", () => {
  expect(renderToStaticMarkup(<DrawerReplyBody contactId="owner-1" data={null} />)).toContain("Loading the reply box");
  expect(renderToStaticMarkup(<DrawerReplyBody contactId="owner-1" data={null} error="502" />)).toContain("Couldn&#x27;t read their open draft — 502");
});

test("the drawer's plain box sends through the same hand-reply route as the work pane", async () => {
  const calls = [];
  globalThis.fetch = vi.fn(async (url, init) => { calls.push([String(url), init]); return { ok: true, json: async () => ({ ok: true, dryRun: true }) }; });
  const { sendHandReply } = await import("../api.js");
  await sendHandReply("owner-1", { text: "Hi" });
  expect(calls[0][0]).toMatch(/\/api\/contacts\/owner-1\/reply(\?|$)/);
  const src = fs.readFileSync(path.join(__dirname, "..", "ContactDrawer.jsx"), "utf8");
  expect(src).toContain("<HandReply");
  expect(src).toContain("<DraftComposer");
});

test("a preview to someone who opted out says they did, and that your own text would still go", () => {
  expect(previewNote({ dryRun: true })).toBe("Previewed only — set CARD_SENDS_ENABLED=true on the broker to send.");
  expect(previewNote({ dryRun: true, optedOut: { via: "sms_keyword", at: null } }))
    .toBe("Previewed only — set CARD_SENDS_ENABLED=true on the broker to send. They opted out of texts (sms keyword): your own text would still go to them.");
});
