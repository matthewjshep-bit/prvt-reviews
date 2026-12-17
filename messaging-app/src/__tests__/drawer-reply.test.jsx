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
import { ContactRecordBody, DrawerReplyBody, DRAWER_REPLY_ID, PlaceLink } from "../ContactDrawer.jsx";
import { previewNote } from "../ConversationPanel.jsx";
import { sendOffLine } from "../Composer.jsx";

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
  expect(previewNote({ dryRun: true })).toBe("Sending is turned off, so nothing went out.");
  expect(previewNote({ dryRun: true, optedOut: { via: "sms_dnd", at: null } }))
    .toBe("Sending is turned off, so nothing went out. They opted out (texted STOP): your own text would still go to them.");
});

// 2026-12-16 walk (W8): Send with sending off said "set CARD_SENDS_ENABLED=true on the broker".
test("Send with sending off says in plain words that nothing went out, the send window's words, not a server setting", () => {
  expect(sendOffLine(false)).toBe("Sending is turned off, so nothing went out.");
  expect(sendOffLine(true)).toBe("Nothing went out. Try again.");
  for (const file of ["Composer.jsx", "ConversationPanel.jsx"]) {
    const src = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
    expect(src, file).not.toMatch(/CARD_SENDS_ENABLED=true/);
  }
});

// 2026-12-10 review of PR #40. Words invented.
test("the preview names how they opted out in plain words, not the broker's code", () => {
  const note = (o) => previewNote({ dryRun: true, optedOut: o });
  expect(note({ via: "tag", tag: "dnc" })).toContain("They opted out (tagged dnc):");
  expect(note({ via: "event", at: null })).toContain("They opted out (asked to be left alone):");
  expect(note({ via: "maybe", at: null })).toContain("They may have opted out (a reply of theirs waits for you):");
  expect(note({ via: "something_new" })).toContain("They opted out: your own text would still go to them.");
  expect(note({ via: "sms_dnd" })).not.toMatch(/sms dnd|sms_dnd/);
});

test("a Hold's words for the work pane's person never land in the drawer's box for someone else", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "ContactDrawer.jsx"), "utf8");
  const boxes = src.match(/<(HandReply|DraftComposer)\b[^>]*\/>/g) || [];
  expect(boxes.length).toBe(2);
  for (const b of boxes) expect(b).toContain("takesCompose={false}");
  for (const f of ["ConversationPanel.jsx", "Composer.jsx"]) {
    expect(fs.readFileSync(path.join(__dirname, "..", f), "utf8")).toContain("if (!takesCompose) return undefined;");
  }
});

// 2026-12-16 simplification: the drawer leads with the conversation.
test("the drawer opens on their conversation and the reply box, and leaves both out where the page behind already shows them", () => {
  const html = renderToStaticMarkup(<ContactRecordBody contactId="owner-1" onClose={() => {}} />);
  expect(html.indexOf("Conversation")).toBeGreaterThan(-1);
  expect(html.indexOf("Loading the reply box")).toBeGreaterThan(html.indexOf("Conversation"));
  const own = renderToStaticMarkup(<ContactRecordBody contactId="owner-1" conversation={false} onClose={() => {}} />);
  expect(own).not.toContain("Loading the reply box");
});

test("an offer in the drawer opens here on a plain click, and Cmd-click keeps the link", () => {
  let opened = 0, stopped = 0;
  const link = PlaceLink({ href: "/?offer_id=o1", onOpen: () => { opened += 1; }, children: "12 Example St" });
  const press = (e) => link.props.onClick({ button: 0, preventDefault: () => { stopped += 1; }, ...e });
  press({}); press({ metaKey: true });
  expect([opened, stopped, link.props.href, link.props.target]).toEqual([1, 1, "/?offer_id=o1", undefined]);
  // Nothing to open it in (the companion window): a new tab.
  const alone = PlaceLink({ href: "/?offer_id=o1", children: "12 Example St" });
  alone.props.onClick({ button: 0, preventDefault: () => { stopped += 1; } });
  expect([stopped, alone.props.target]).toEqual([1, "_blank"]);
});

test("a draft deleted while its form is open isn't saved back", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "NewOffer.jsx"), "utf8");
  const heard = src.slice(src.indexOf("onOfferChanged((msg)"));
  expect(heard.indexOf("msg.deleted")).toBeGreaterThan(-1);
  expect(heard.slice(heard.indexOf("msg.deleted"), heard.indexOf("msg.local"))).toContain("saver.current.cancel()");
});

// 2026-12-16 walk (N5): the drawer's box was the bot's draft without the
// person's offers, so a reply naming a number of ours we've since changed went
// on the first press there, while the work pane said so and asked twice.
test("in the drawer, the bot's reply that names an old number of ours says so above Send, as in the open offer", () => {
  const requoted = { id: "o1", contactId: "owner-1", status: "sent", address: "12 Elm St, Renton, WA", cashAmount: 322000, revisions: [{ ts: "2026-12-16T20:00:00Z", from: 300000, to: 322000 }] };
  const draft = { id: "d1", contactId: "owner-1", status: "draft", party: "agent", reply: "On 12 Elm St we can hold at 300,000.", propertyAddress: "12 Elm St, Renton, WA", createdAt: "2026-12-16T19:00:00Z" };
  const html = renderToStaticMarkup(<DrawerReplyBody contactId="owner-1" name="Robin" data={{ drafts: [draft], sendsEnabled: false, now: null }} offers={[requoted]} />);
  expect(html).toContain("an old number of ours. Our offer is now $322,000");
  // The drawer feeds the box the offers it shows for them.
  const src = fs.readFileSync(path.join(__dirname, "..", "ContactDrawer.jsx"), "utf8");
  expect(src).toMatch(/<DrawerConversation .*offers=\{currentOffers\} \/>/);
});
