// cold-agent-spacing.test.mjs — what our side of a GHL thread looks like to
// the spacing rules (2026-10-27). The intro and check-in emails this file
// mostly tested were retired 2026-11-30; the thread reader stayed.
//
// Matt: "why did we send this person so much outreach? We should make sure
// that it is being staggered more." A Snohomish listing agent, never a
// reply: our first text 10/19 12:24, the bulk email (a script outside the
// app) 3:47 the same afternoon, the app's own intro email 10/22, the
// follow-up text 10/27, and STOP 53 minutes later. Of 416 agents first
// texted since 10/13 who never answered, 83 had two touches inside 24 hours
// (3.6% STOPped, against 1.2% when every touch was a day or more apart).
// The texts were already 72 hours apart; an email only waited 20 hours
// after a text, and never saw a text or email sent from outside the app.
//
// Real file store, fake GHL.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import assert from "node:assert/strict";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cold-agent-spacing-test-"));
process.env.DATA_DIR = dir;
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const { store } = await import("./store.js");
const { ourLastTouches } = await import("./ghl.js");
await store.init();

const DAY = 86400000;
const NOW = Date.parse("2026-10-27T16:00:00Z");
const iso = (t) => new Date(t).toISOString();
const ago = (days) => iso(NOW - days * DAY);

/* ---------- what went out from outside the app counts ---------- */

test("our last text or email in their GHL thread is read from any sender, failed sends aside", () => {
  const msgs = [
    { direction: "outbound", messageType: "TYPE_SMS", dateAdded: ago(8), status: "delivered" },
    { direction: "outbound", messageType: "TYPE_EMAIL", dateAdded: ago(7.9) },
    { direction: "inbound", messageType: "TYPE_SMS", dateAdded: ago(1) },
    { direction: "outbound", messageType: "TYPE_SMS", dateAdded: ago(0.5), status: "failed" },
    { direction: "outbound", messageType: "TYPE_ACTIVITY_CONTACT", dateAdded: ago(0.2) },
  ];
  assert.deepEqual(ourLastTouches(msgs), { lastAt: Date.parse(ago(7.9)), emailedAt: Date.parse(ago(7.9)) });
  assert.deepEqual(ourLastTouches([]), { lastAt: null, emailedAt: null });
});

