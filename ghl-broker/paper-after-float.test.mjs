// paper-after-float.test.mjs — the written offer follows a float nobody
// answered (2026-10-02). Driven through the real router's runner against the
// JSON store, with a fake GHL that records what would have gone out.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "paper-after-float-test-"));
process.env.CARD_SENDS_ENABLED = "true";

const { store } = await import("./store.js");
const { default: createOffersRouter } = await import("./routes/offers.js");
const { recordEvent } = await import("./contact-record.js");
const { machineDid } = await import("./shared/flow.js");

const LOC = "loc-paper-float";
const sent = [];
// What GHL says about a contact beyond the usual (an opt-out), by id.
const ghlExtra = {};
// Contacts GHL answers a 500 for, by id.
const ghlDown = new Set();
const client = {
  call: async (p, o = {}) => {
    const method = o.method || "GET";
    if (method === "GET" && /^\/contacts\/[^/?]+$/.test(p)) {
      if (ghlDown.has(p.split("/").pop())) throw Object.assign(new Error("GHL GET contact -> 500"), { status: 500 });
      return { contact: { id: p.split("/").pop(), firstName: "Dana", phone: "+12065550100", email: "dana@example.com", ...(ghlExtra[p.split("/").pop()] || {}) } };
    }
    if (method === "POST" && p.startsWith("/conversations/messages")) {
      sent.push(typeof o.body === "string" ? JSON.parse(o.body || "{}") : o.body || {});
      return { messageId: `m${sent.length}` };
    }
    return {};
  },
};
const router = createOffersRouter({
  resolveLocation: () => ({ locationId: LOC, client }),
  uploadDir: process.env.DATA_DIR,
  publicBaseUrl: "http://127.0.0.1:4996",
});
await store.init();
await store.saveOfferSettings(LOC, {
  conversationAi: { enabled: true, parties: { agent: { sendOffer: { afterFloat: { enabled: true } } } } },
});

// Friday 2026-10-02 2pm Pacific the number went out; Tuesday 11am it's quiet.
const FLOAT_AT = "2026-10-02T21:00:00.000Z";
const TUESDAY = Date.parse("2026-10-06T18:00:00Z");
async function floated(contactId, extra = {}) {
  const offer = await store.createOffer({
    id: crypto.randomUUID(), locationId: LOC, contactId, contactName: "Dana Agent",
    address: `${Math.floor(Math.random() * 9000) + 1000} Main St, Tacoma, WA 98402`, cashAmount: 300000,
    imageUrl: "https://example.com/offer.png", pdfUrl: "https://example.com/offer.pdf",
    calc: { settings: {}, inputs: {}, offers: {} }, createdAt: "2026-10-02T20:00:00.000Z", status: "new", statusHistory: [],
    autoUnderwrite: { passed: true }, proactive: { realmCheckAt: "2026-10-02T20:59:00.000Z" }, ...extra,
  });
  await store.createReplyDraft({
    locationId: LOC, contactId, status: "sent", sentAt: FLOAT_AT, channel: "sms", inbound: "",
    outbound: { kind: "realm_check", offerId: offer.id, address: offer.address, amount: offer.cashAmount }, reply: "Based on our analysis we can likely do around 300ish", createdAt: "2026-10-02T20:59:00.000Z",
  });
  return offer;
}

test("a floated number nobody answered gets the written offer, for their records", async () => {
  const offer = await floated("agent-quiet");
  const r = await router.sendPaperAfterSilence({ client, locationId: LOC, now: TUESDAY });
  assert.equal(r.sent, 1);
  const sms = sent.find((m) => m.contactId === "agent-quiet" && m.type === "SMS");
  assert.ok(sms, "a text went");
  assert.match(sms.message, /sending our written offer on .* over so you have it on file/);
  // What the carriers block stays out of the text (2026-10-02): no "cash", no
  // "as-is", and the page link rides in the email that's going too.
  assert.doesNotMatch(sms.message, /\bcash\b|as-is|https?:/i, sms.message);
  assert.match(sms.message, /comps and numbers are in your email/);
  const mail = sent.find((m) => m.contactId === "agent-quiet" && m.type === "Email");
  assert.match(String(mail?.html || ""), /\/o\//, "the page link is in the email");
  const after = await store.getOffer(offer.id);
  assert.equal(after.paperAfterFloat.status, "sent");
  assert.ok((after.sends || []).length, "the ledger has the send");
});

test("the silence send counts as the machine's on Flow", async () => {
  const events = await store.listContactEvents(LOC, "agent-quiet", { limit: 50 });
  const ev = events.find((e) => e.type === "offer_sent");
  assert.equal(ev.data.by, "after_float");
  assert.equal(ev.data.forRecord, true);
  assert.equal(machineDid(ev), true);
});

test("it goes once", async () => {
  const before = sent.length;
  const r = await router.sendPaperAfterSilence({ client, locationId: LOC, now: TUESDAY + 3600000 });
  assert.equal(r.sent, 0);
  assert.equal(sent.length, before);
});

test("an agent who answered after the float is left to the reply path", async () => {
  const offer = await floated("agent-answered");
  await recordEvent({ store, locationId: LOC, contactId: "agent-answered", type: "text_summary", at: "2026-10-05T17:00:00.000Z", source: "ghl", data: { inbound: "seller wants list" } });
  const r = await router.sendPaperAfterSilence({ client, locationId: LOC, now: TUESDAY });
  assert.equal(r.sent, 0);
  assert.equal((await store.getOffer(offer.id)).paperAfterFloat, undefined, "nothing claimed");
});

test("a stopped or unsubscribed agent gets no paper", async () => {
  const stopped = await floated("agent-stopped");
  await recordEvent({ store, locationId: LOC, contactId: "agent-stopped", type: "drive_stopped", at: "2026-10-03T17:00:00.000Z", source: "operator", data: { reason: "" } });
  const unsub = await floated("agent-unsub");
  await recordEvent({ store, locationId: LOC, contactId: "agent-unsub", type: "unsubscribed", at: "2026-10-03T17:00:00.000Z", source: "ghl", data: {} });
  const before = sent.length;
  await router.sendPaperAfterSilence({ client, locationId: LOC, now: TUESDAY });
  assert.equal(sent.filter((m) => ["agent-stopped", "agent-unsub"].includes(m.contactId)).length, 0);
  assert.equal((await store.getOffer(stopped.id)).paperAfterFloat, undefined);
  assert.equal((await store.getOffer(unsub.id)).paperAfterFloat, undefined);
  assert.ok(sent.length >= before);
});

test("an agent who unsubscribed from email or is tagged dnc gets no paper by text or email", async () => {
  ghlExtra["agent-email-off"] = { dndSettings: { Email: { status: "active" } } };
  ghlExtra["agent-dnc"] = { tags: ["agent", "dnc"] };
  const emailOff = await floated("agent-email-off");
  const dnc = await floated("agent-dnc");
  await router.sendPaperAfterSilence({ client, locationId: LOC, now: TUESDAY });
  assert.equal(sent.filter((m) => ["agent-email-off", "agent-dnc"].includes(m.contactId)).length, 0, "no text and no email");
  for (const o of [emailOff, dnc]) {
    const after = await store.getOffer(o.id);
    assert.equal(after.paperAfterFloat?.status, "held", o.contactId);
    assert.match(after.paperAfterFloat.reason, /they opted out/);
  }
});

test("nothing goes at night, or with the switch off", async () => {
  await floated("agent-night");
  const night = Date.parse("2026-10-07T06:00:00Z");   // 11pm Pacific
  assert.equal((await router.sendPaperAfterSilence({ client, locationId: LOC, now: night })).sent, 0);
  const saved = await store.getOfferSettings(LOC);
  await store.saveOfferSettings(LOC, { ...saved, conversationAi: { enabled: true, parties: { agent: { sendOffer: { afterFloat: { enabled: false } } } } } });
  assert.equal((await router.sendPaperAfterSilence({ client, locationId: LOC, now: TUESDAY })).sent, 0);
  await store.saveOfferSettings(LOC, saved);
});

test("the day's number caps it", async () => {
  const saved = await store.getOfferSettings(LOC);
  await store.saveOfferSettings(LOC, { ...saved, conversationAi: { enabled: true, parties: { agent: { sendOffer: { afterFloat: { enabled: true, dailyCap: 1 } } } } } });
  await floated("agent-cap-1");
  await floated("agent-cap-2");
  const wed = Date.parse("2026-10-07T18:00:00Z");
  const r = await router.sendPaperAfterSilence({ client, locationId: LOC, now: wed });
  assert.equal(r.sent, 1);
  const r2 = await router.sendPaperAfterSilence({ client, locationId: LOC, now: wed + 60000 });
  assert.equal(r2.sent, 0, "one a day");
  await store.saveOfferSettings(LOC, saved);
});

/* ---------- 2026-10-08: an answer that wasn't a pass (afterFloat.onNeutral) ---------- */

const THURSDAY = Date.parse("2026-10-08T18:00:00Z");
async function answeredWith(contactId, inbound, extra = {}, offerExtra = {}) {
  const offer = await floated(contactId, offerExtra);
  await store.createReplyDraft({
    locationId: LOC, contactId, status: "sent", party: "agent", intent: "question", channel: "sms", inbound,
    reply: "Understood, thanks.", createdAt: "2026-10-05T17:00:00.000Z", sentAt: "2026-10-05T17:01:00.000Z", ...extra,
  });
  return offer;
}
const withNeutral = async (on) => {
  const saved = await store.getOfferSettings(LOC);
  await store.saveOfferSettings(LOC, { ...saved, conversationAi: { enabled: true, parties: { agent: { sendOffer: { afterFloat: { enabled: true, onNeutral: on } } } } } });
};

test("an agent who can't answer for the seller still gets our written offer", async () => {
  const offer = await answeredWith("agent-colleague", "I can't answer for the seller, call my colleague");
  await withNeutral(false);
  await router.sendPaperAfterSilence({ client, locationId: LOC, now: THURSDAY });
  assert.equal(sent.filter((m) => m.contactId === "agent-colleague").length, 0, "the switch is off by default");
  await withNeutral(true);
  await router.sendPaperAfterSilence({ client, locationId: LOC, now: THURSDAY });
  const sms = sent.find((m) => m.contactId === "agent-colleague" && m.type === "SMS");
  assert.ok(sms, "a text went");
  assert.match(sms.message, /so you have it on file/);
  const after = await store.getOffer(offer.id);
  assert.equal(after.paperAfterFloat.status, "sent");
  assert.equal(after.paperAfterFloat.after, "neutral");
  const ev = (await store.listContactEvents(LOC, "agent-colleague", { limit: 50 })).find((e) => e.type === "offer_sent");
  assert.equal(ev.data.by, "after_answer");
  assert.equal(machineDid(ev), true);
});

test("an agent who agrees with numbers built on her own figures gets the written offer", async () => {
  await withNeutral(true);
  const rough = { autoUnderwrite: { passed: false, basis: "agent_numbers" } };
  await answeredWith("agent-agrees", "I actually agree on those numbers", { intent: "realm_yes" }, rough);
  await answeredWith("agent-rough-neutral", "let me see what the seller says", {}, rough);
  await router.sendPaperAfterSilence({ client, locationId: LOC, now: THURSDAY + 60000 });
  assert.ok(sent.some((m) => m.contactId === "agent-agrees" && m.type === "SMS"), "a yes puts the rough number on paper");
  assert.equal(sent.filter((m) => m.contactId === "agent-rough-neutral").length, 0, "a neutral answer doesn't");
});

test("a pass after a float doesn't send paper on the neutral rule", async () => {
  await withNeutral(true);
  await answeredWith("agent-no", "seller won't go that low, we'll pass", { intent: "rejection" });
  await answeredWith("agent-sold", "that one is pending now");
  await router.sendPaperAfterSilence({ client, locationId: LOC, now: THURSDAY + 120000 });
  assert.equal(sent.filter((m) => ["agent-no", "agent-sold"].includes(m.contactId)).length, 0);
});

/* ---------- 2026-10-15: price once (shared/number-stance.js) ---------- */

test("a big house with no read from the agent gets no written offer by machine while the high-stakes switch is on", async () => {
  const saved = await store.getOfferSettings(LOC);
  const hs = (enabled) => store.saveOfferSettings(LOC, { ...saved, conversationAi: { enabled: true, parties: { agent: {
    sendOffer: { afterFloat: { enabled: true } }, realmCheck: { enabled: true, highStakes: { enabled, overAmount: 500000 } } } } } });
  await hs(true);
  const big = await floated("agent-big", { cashAmount: 610000, autoUnderwrite: { passed: true, photosAnalyzed: 12 } });
  const fri = Date.parse("2026-10-09T18:00:00Z");
  await router.sendPaperAfterSilence({ client, locationId: LOC, now: fri });
  assert.equal(sent.filter((m) => m.contactId === "agent-big").length, 0, "range only until we have their read");
  assert.equal((await store.getOffer(big.id)).paperAfterFloat, undefined, "nothing claimed");
  // The same house once the agent gave us their read: paper as before.
  await recordEvent({ store, locationId: LOC, contactId: "agent-big", type: "agent_estimate", at: "2026-10-02T21:30:00.000Z", address: big.address, source: "conversation", data: { arv: 820000, rehab: 90000 } });
  // Their read came in a reply, which the silence rule leaves to the
  // conversation; the conversation's send goes through the same door.
  const deps = router.conversationDepsFor({ locationId: LOC, client, saved: await store.getOfferSettings(LOC) });
  const r = await deps.sendOfferDocs({ contactId: "agent-big", offerId: big.id, unattended: true, forRecord: true, by: "after_float", transcript: "" });
  assert.equal(r.ok, true, r.reason);
  // With no read, the door itself holds machine paper and says why.
  const other = await floated("agent-big-2", { cashAmount: 610000, autoUnderwrite: { passed: true, photosAnalyzed: 12 } });
  const held = await deps.sendOfferDocs({ contactId: "agent-big-2", offerId: other.id, unattended: true, forRecord: true, by: "after_float", transcript: "" });
  assert.equal(held.ok, false);
  assert.equal(held.held, true);
  assert.match(held.reason, /high-stakes \(over 500K\): a range only until we have their read on the value and the work/);
  assert.match((await store.getOffer(other.id)).paperHeld.reason, /no paper by machine/);
  // A person pressing Send has decided.
  const pressed = await deps.sendOfferDocs({ contactId: "agent-big-2", offerId: other.id, transcript: "" });
  assert.equal(pressed.ok, true, pressed.reason);
  await hs(false);
  await store.saveOfferSettings(LOC, saved);
});

test("a listed house far under the seller's number is stamped no-fit for Matt, with no number floated and no paper", async () => {
  const saved = await store.getOfferSettings(LOC);
  await store.saveOfferSettings(LOC, { ...saved, autoPricing: { enabled: true }, aiApiKey: "k", conversationAi: { enabled: true, parties: { agent: {
    realmCheck: { enabled: true }, takeCheck: { enabled: true }, listedFirst: { enabled: true, minPctOfTheirs: 75 } } } } });
  const offer = await store.createOffer({
    id: crypto.randomUUID(), locationId: LOC, contactId: "agent-far", contactName: "Pat Agent", address: "18 Fern Way, Kent, WA 98030",
    cashAmount: 410000, calc: { settings: {}, inputs: { askingPrice: 525000, arv: 620000, repairs: 90000 }, offers: {} },
    createdAt: new Date().toISOString(), status: "new", statusHistory: [], autoUnderwrite: { passed: true },
  });
  await recordEvent({ store, locationId: LOC, contactId: "agent-far", type: "property_details", at: new Date().toISOString(), address: offer.address, source: "conversation", data: { sellerAsk: 600000 } });
  const before = sent.length;
  const deps = router.conversationDepsFor({ locationId: LOC, client, saved: await store.getOfferSettings(LOC) });
  const r = await deps.floatOffer({ offerId: offer.id });
  assert.match(String(r.skipped), /ours is 68% of the seller's 600K/);
  const after = await store.getOffer(offer.id);
  assert.equal(after.noFit.theirs, 600000);
  assert.equal(after.noFit.source, "seller");
  assert.equal(after.status, "new", "not passed: Matt prices it");
  assert.equal(after.proactive?.realmCheckAt, undefined, "no number floated");
  assert.equal(sent.length, before, "nothing sent");
  await store.saveOfferSettings(LOC, saved);
});

test("the machine's letter asks for the write-up only at a number Matt approved", async () => {
  const deps = router.conversationDepsFor({ locationId: LOC, client, saved: await store.getOfferSettings(LOC) });
  const plain = await floated("agent-unapproved");
  const before = sent.length;
  const r = await deps.sendOfferDocs({ contactId: "agent-unapproved", offerId: plain.id, unattended: true, forRecord: true, by: "after_float", transcript: "" });
  assert.equal(r.ok, true, r.reason);
  const sms = sent.slice(before).find((m) => m.contactId === "agent-unapproved" && m.type === "SMS");
  assert.doesNotMatch(sms.message, /NWMLS|represent us/, sms.message);
  const mail = sent.slice(before).find((m) => m.contactId === "agent-unapproved" && m.type === "Email");
  assert.doesNotMatch(String(mail?.html || ""), /NWMLS/);
  const ok = await floated("agent-approved", { approved: { amount: 300000, at: "2026-10-02T20:30:00.000Z", by: "today" } });
  const mid = sent.length;
  await deps.sendOfferDocs({ contactId: "agent-approved", offerId: ok.id, unattended: true, forRecord: true, by: "after_float", transcript: "" });
  const sms2 = sent.slice(mid).find((m) => m.contactId === "agent-approved" && m.type === "SMS");
  // The offer text's words since 2026-11-09 (shared/offer-send-text.js).
  assert.match(sms2.message, /write it up on NWMLS forms and represent us/);
});

// 2026-11: nothing the machine starts goes on a weekend the page keeps, or
// on a day Matt lists as off. This letter goes straight out, past the send
// clock, so it asks itself.
test("the written offer waits out a weekend and a day off", async () => {
  const saved = await store.getOfferSettings(LOC);
  await store.saveOfferSettings(LOC, { ...saved, conversationAi: { enabled: true, autoSend: { offDays: ["2026-10-13"] }, parties: { agent: { sendOffer: { afterFloat: { enabled: true } } } } } });
  const offer = await floated("agent-long-weekend");
  const mine = () => sent.filter((m) => m.contactId === "agent-long-weekend").length;
  await router.sendPaperAfterSilence({ client, locationId: LOC, now: Date.parse("2026-10-10T18:00:00Z"), limit: 50 });   // Saturday 11am
  await router.sendPaperAfterSilence({ client, locationId: LOC, now: Date.parse("2026-10-13T18:00:00Z"), limit: 50 });   // the Tuesday listed
  assert.equal(mine(), 0);
  assert.equal((await store.getOffer(offer.id)).paperAfterFloat, undefined, "nothing claimed");
  await router.sendPaperAfterSilence({ client, locationId: LOC, now: Date.parse("2026-10-14T18:00:00Z"), limit: 50 });
  assert.ok(mine() > 0, "it goes the next working day");
  await store.saveOfferSettings(LOC, saved);
});

// The written offer the machine put off to the next open minute (a clean
// underwrite after hours, or the nightly audit after a yes) goes on the
// broker's tick, past the send clock, so it waits out a weekend and a day
// off the same way.
test("a written offer waiting for the morning waits out a weekend and a day off", async () => {
  const saved = await store.getOfferSettings(LOC);
  await store.saveOfferSettings(LOC, { ...saved, conversationAi: { enabled: true, autoSend: { offDays: ["2026-10-13"] } } });
  const who = "agent-letter-waits";
  const offer = await floated(who, { autoSendPending: { reason: "outside the auto-send hours", at: "2026-10-09T23:30:00.000Z", by: "audit" } });
  await store.createReplyDraft({
    locationId: LOC, contactId: who, status: "sent", sentAt: "2026-10-09T23:00:00.000Z", channel: "sms", inbound: "ok",
    reply: "Thanks", intent: "acceptance", createdAt: "2026-10-09T23:00:00.000Z",
  });
  const mine = () => sent.filter((m) => m.contactId === who).length;
  await router.retryPendingOfferSends({ client, locationId: LOC, now: Date.parse("2026-10-10T18:00:00Z") });   // Saturday 11am
  await router.retryPendingOfferSends({ client, locationId: LOC, now: Date.parse("2026-10-13T18:00:00Z") });   // the Tuesday listed
  assert.equal(mine(), 0);
  assert.ok((await store.getOffer(offer.id)).autoSendPending, "it's still waiting");
  await router.retryPendingOfferSends({ client, locationId: LOC, now: Date.parse("2026-10-14T18:00:00Z") });
  assert.ok(mine() > 0, "it goes the next working day");
  await store.saveOfferSettings(LOC, saved);
});

/* ---------- the opt-out check can't be read (the 2026-12-05 audit, A5) ---------- */

// Wednesday noon Pacific, with room in the day for everyone still due.
const WED_NOON = Date.parse("2026-10-14T19:00:00Z");
const roomToday = async () => {
  const saved = await store.getOfferSettings(LOC);
  await store.saveOfferSettings(LOC, { ...saved, conversationAi: { enabled: true, parties: { agent: { sendOffer: { afterFloat: { enabled: true, dailyCap: 200 } } } } } });
  return saved;
};

test("a written offer whose opt-out check can't be read is tried again on the next tick, not sent and not given up", async () => {
  const saved = await roomToday();
  const who = "agent-check-unread";
  const offer = await floated(who);
  const mine = () => sent.filter((m) => m.contactId === who).length;
  ghlDown.add(who);
  try {
    await router.sendPaperAfterSilence({ client, locationId: LOC, now: WED_NOON, limit: 50 });
    assert.equal(mine(), 0, "nothing went on a check that wasn't made");
    assert.equal((await store.getOffer(offer.id)).paperAfterFloat, undefined, "the claim is given back for the next tick");
  } finally { ghlDown.delete(who); }
  await router.sendPaperAfterSilence({ client, locationId: LOC, now: WED_NOON + 15 * 60000, limit: 50 });
  assert.ok(mine() > 0, "read on the next tick, it goes");
  assert.equal((await store.getOffer(offer.id)).paperAfterFloat?.status, "sent");
  await store.saveOfferSettings(LOC, saved);
});

test("a written offer waiting to send stays waiting when its opt-out check can't be read", async () => {
  const saved = await store.getOfferSettings(LOC);
  await store.saveOfferSettings(LOC, { ...saved, conversationAi: { enabled: true } });
  const who = "agent-pending-unread";
  const offer = await floated(who, { autoSendPending: { reason: "outside the auto-send hours", at: "2026-10-14T15:00:00.000Z", by: "audit" } });
  await store.createReplyDraft({
    locationId: LOC, contactId: who, status: "sent", sentAt: "2026-10-14T14:00:00.000Z", channel: "sms", inbound: "ok",
    reply: "Thanks", intent: "acceptance", createdAt: "2026-10-14T14:00:00.000Z",
  });
  const mine = () => sent.filter((m) => m.contactId === who).length;
  ghlDown.add(who);
  try {
    await router.retryPendingOfferSends({ client, locationId: LOC, now: WED_NOON });
    assert.equal(mine(), 0, "nothing went on a check that wasn't made");
    const held = await store.getOffer(offer.id);
    assert.ok(held.autoSendPending, "still waiting");
    assert.equal(held.autoSendGaveUp, undefined, "not given up");
  } finally { ghlDown.delete(who); }
  await router.retryPendingOfferSends({ client, locationId: LOC, now: WED_NOON + 15 * 60000 });
  assert.ok(mine() > 0, "read on the next tick, it goes");
  await store.saveOfferSettings(LOC, saved);
});
