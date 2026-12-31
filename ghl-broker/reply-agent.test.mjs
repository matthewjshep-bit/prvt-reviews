import test from "node:test";
import { calculateOffers } from "./shared/offer-calc.js";
import assert from "node:assert/strict";
import { normalizeDispoAutopilot } from "./dispo-autopilot.js";
import {
  evaluateReplyGates, callsThemOurName, talksAboutUsAsSomeoneElse, moneyIn, summarizeOffers, countToday, startReply,
  sendReplyDraft, dismissReplyDraft, listJobs, _resetJobs, houseWordsFor,
  AUTO_SENDABLE_INTENTS, RA_DEFAULT_DAILY_CAP, RA_MAX_SMS_CHARS,
} from "./reply-agent.js";

/* ---------- fixtures ---------- */

const DRAFT = {
  intent: "question", confidence: "high", needsHuman: false, humanReason: "",
  reply: "Yes, still interested, our 410k cash offer on 12 Elm stands through Friday.",
  summary: "Agent asked if we're still interested; draft confirms the standing offer.",
  propertyAddress: "12 Elm St", counterAmount: 0,
};
const gate = (over = {}, ctx = {}) =>
  evaluateReplyGates({ draft: { ...DRAFT, ...over }, allowedAmounts: [410000], inboundMessage: "still interested?", ...ctx });

/* ---------- names ---------- */

test("calling the agent by OUR name is flagged — Nate got 'Thanks, Matt.' (1322 N Mamer Rd)", () => {
  const who = { selfName: "Matt Shepherd", contactName: "Nate Wright" };
  const g = gate({ reply: "Thanks, Matt. I'll reach out if I need anything else after I see it." }, who);
  assert.equal(g.ok, false);
  assert.match(g.flags.join(";"), /our name/);
  for (const r of ["Hey Matt, sounds good", "Sounds good Matt!", "Matt, I'll swing by tomorrow.", "ok matt"]) {
    assert.equal(callsThemOurName(r, who), true, r);
  }
  for (const r of ["This is Matt with Shep Flips.", "I'm Matt, I buy houses as-is.", "Talk soon\nMatt", "Talk soon - Matt", "Thanks, Nate.",
    // the check-in drafts sign off this way; signing is not addressing
    "Hey Doug, checking back on 18408 SE 44th St. Been a couple weeks. Thanks, Matt",
    "Hey Saundra, it's Matt. Checking back on 13041 SE 208th, still sitting?"]) {
    assert.equal(callsThemOurName(r, who), false, r);
  }
  assert.equal(callsThemOurName("Talk soon, Matt S.", { ...who, signOff: "Matt S." }), false, "the persona sign-off is ours");
  assert.equal(callsThemOurName("Thanks, Matt.", { selfName: "Matt", contactName: "Matt Jones" }), false, "they share it");
  assert.equal(gate({}, who).ok, true);
});

test("the bot never talks about Matt as someone else — 'I'll flag it to Matt' made an agent ask who she'd been texting all day (Gig Harbor, 2026-10-21)", () => {
  const who = { selfName: "Matt", contactName: "Mandy" };
  const g = gate({ reply: "Appreciate the offer, I'll flag it to Matt in case he's got questions before he signs tonight." }, who);
  assert.equal(g.ok, false);
  assert.match(g.flags.join(";"), /talks about Matt as someone else/);
  for (const r of ["Let me grab Matt and have him call you.", "Matt will get back to you on the number.", "Matt's out today, back tomorrow.",
    "I'll check with Matt.", "I'll pass it to matt tonight.", "Easier to go over terms on a quick call with Matt."]) {
    assert.equal(talksAboutUsAsSomeoneElse(r, who), true, r);
  }
  for (const r of ["It's Matt, just been slammed tonight.", "This is Matt with Shep Flips.", "I'm Matt, I fix up houses locally.",
    "Hey, Matt here — saw your listing.", "Email's matt@shepflips.com, send them over.", "Buyer is Matthew Shepherd and/or assigns.",
    "Hey Doug, checking back on 18408 SE 44th St. Thanks, Matt", "Talk soon\nMatt", "Let me give you a quick call on that."]) {
    assert.equal(talksAboutUsAsSomeoneElse(r, who), false, r);
  }
  // The answer the page saves for "are you a bot?" is said exactly as saved.
  const botAnswer = "I'm an assistant on Matt's team keeping up with texts! Happy to help either way.";
  assert.equal(talksAboutUsAsSomeoneElse(botAnswer, { ...who, botAnswer }), false);
  assert.equal(talksAboutUsAsSomeoneElse("I'll flag it to Matt.", { selfName: "Matt", contactName: "Matt Jones" }), false, "they share it");
  assert.equal(talksAboutUsAsSomeoneElse("I'll flag it to Matt.", { selfName: "" }), false, "no persona, no name to check");
});

/* ---------- the money guard ---------- */

test("money is read the way agents text it", () => {
  assert.deepEqual(moneyIn("would you do $410,000? or 415k. maybe 1.2M. $1.25m"), [410000, 415000, 1200000, 1250000]);
});

test("days, years and street numbers are not money", () => {
  assert.deepEqual(moneyIn("close in 14 days, built 1968, 12 Elm St, 3 beds"), []);
});

test("a draft that quotes our own offer passes", () => {
  const g = gate();
  assert.equal(g.ok, true, g.flags.join(" · "));
  assert.deepEqual(g.flags, []);
});

test("a draft that names a number not in the offer book is flagged — the rule that is not a judgment call", () => {
  const g = gate({ reply: "We could go to $425,000 on 12 Elm." });
  assert.equal(g.ok, false);
  assert.match(g.flags.join(" · "), /names \$425,000, which is not in the offer book/);
});

test("echoing a number the agent themselves said is allowed", () => {
  const g = gate(
    { intent: "question", reply: "I hear you on 425k — let me look at it and get back to you today." },
    { inboundMessage: "any chance you'd do 425k?" }
  );
  assert.deepEqual(g.flags, []);
});

/* ---------- what a person has to decide ---------- */

test("a counter is a person's call even when the model is sure", () => {
  const g = gate({ intent: "counter", needsHuman: true, humanReason: "the agent named a higher number", counterAmount: 425000,
    reply: "Let me run that by my partner and get back to you this afternoon." });
  assert.equal(g.ok, false);
  assert.match(g.flags[0], /a counter is a person's call/);
  assert.match(g.flags[1], /named a higher number/);
});

test("the auto-sendable list is short and excludes everything that commits us", () => {
  for (const i of ["counter", "acceptance", "wants_call", "scheduling", "proof_of_funds", "other"]) {
    assert.equal(AUTO_SENDABLE_INTENTS.has(i), false, i);
  }
  assert.equal(AUTO_SENDABLE_INTENTS.has("question"), true);
  assert.equal(AUTO_SENDABLE_INTENTS.has("rejection"), true);
  // "I have a property" → "what's the address?" commits nothing; it may send.
  assert.equal(AUTO_SENDABLE_INTENTS.has("new_property"), true);
  assert.equal(AUTO_SENDABLE_INTENTS.has("deal_available"), true);
});

test("medium confidence holds", () => {
  assert.match(gate({ confidence: "medium" }).flags.join(" · "), /only medium confidence/);
});

test("an empty draft on anything but small talk holds; empty small talk is fine", () => {
  assert.match(gate({ reply: "" }).flags.join(" · "), /came back empty/);
  assert.equal(gate({ intent: "small_talk", reply: "" }).ok, true);
});

test("a novel of a text is flagged; the same length as an email is not", () => {
  const long = "x".repeat(RA_MAX_SMS_CHARS + 1);
  assert.match(gate({ reply: long }).flags.join(" · "), /too long for a text/);
  assert.equal(gate({ reply: long }, { channel: "email" }).ok, true);
});

/* ---------- the offer book, as the model sees it ---------- */

const OFFERS = [
  { address: "12 Elm St, Renton, WA", cashAmount: 410000, status: "sent", createdAt: "2026-08-20T00:00:00Z",
    inputs: { askingPrice: 525000 }, sends: [{ ts: "2026-08-21T00:00:00Z", channels: ["sms"] }], validLabel: "through Sep 5" },
  { address: "40 Oak Ave, Kent, WA", cashAmount: null, status: "draft", createdAt: "2026-09-01T00:00:00Z" },
  { address: "7 Pine Ct, Kent, WA", cashAmount: 300000, status: "passed", createdAt: "2026-07-01T00:00:00Z", statusNote: "went with a retail buyer" },
];

test("the summary is newest first and every number in it is one the reply may say", () => {
  const s = summarizeOffers(OFFERS, { now: Date.parse("2026-09-03T00:00:00Z") });
  assert.equal(s.count, 3);
  const lines = s.text.split("\n");
  assert.match(lines[0], /^- 40 Oak Ave.*still being underwritten \(no number yet\)/);
  assert.match(lines[1], /12 Elm St.*our cash offer \$410,000 \(asking \$525,000\) — status: sent, waiting on the agent sent 13 days ago by sms$/);
  assert.doesNotMatch(s.text, /valid through|expires/, "an offer stands until they answer — no date for the bot to call a deadline");
  assert.match(lines[2], /7 Pine Ct.*\$300,000.*agent passed.*note: went with a retail buyer/);
  // 400000: the rough figure at or under 410,000 (down to the nearest 25k) — see "a rough version of our number".
  assert.deepEqual([...s.amounts].sort((a, b) => a - b), [300000, 400000, 410000, 525000]);
});

test("the summary is capped so a prolific agent doesn't blow the context", () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ address: `${i} Any St`, cashAmount: 100000 + i, createdAt: `2026-01-${String(i + 1).padStart(2, "0")}T00:00:00Z` }));
  assert.equal(summarizeOffers(many).count, 8);
});

/* ---------- the front door ---------- */

const fakeStore = (drafts = []) => {
  const rows = new Map(drafts.map((d) => [d.id, d]));
  return {
    rows,
    listReplyDrafts: async (_loc, { status = null, contactId = null, since = null } = {}) =>
      [...rows.values()].filter((d) => (!status || d.status === status) && (!contactId || d.contactId === contactId) && (!since || d.createdAt >= since)),
    getReplyDraft: async (id) => rows.get(id) || null,
    updateReplyDraft: async (id, doc) => { if (!rows.has(id)) return false; rows.set(id, doc); return true; },
    createReplyDraft: async (doc) => { const full = { ...doc, id: `d${rows.size + 1}`, createdAt: new Date().toISOString() }; rows.set(full.id, full); return full; },
    listOffers: async () => [],
    // The contact record, in memory — enough for a pipeline test to read the trail it leaves.
    profiles: new Map(), events: new Map(),
    async getContactProfile(loc, id) { return this.profiles.get(`${loc}|${id}`) || null; },
    async upsertContactProfile(loc, id, patch) {
      const prev = this.profiles.get(`${loc}|${id}`) || { locationId: loc, contactId: id, facts: {}, tags: [] };
      const row = { ...prev, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined && v !== null)) };
      this.profiles.set(`${loc}|${id}`, row); return row;
    },
    async appendContactEvents(loc, id, events) {
      const list = this.events.get(`${loc}|${id}`) || []; const keys = new Set(list.map((e) => e.dedupeKey).filter(Boolean));
      let inserted = 0; for (const e of events) { if (e.dedupeKey && keys.has(e.dedupeKey)) continue; list.push(e); if (e.dedupeKey) keys.add(e.dedupeKey); inserted++; }
      this.events.set(`${loc}|${id}`, list); return { inserted, skipped: events.length - inserted };
    },
    async listContactEvents(loc, id, { types = null } = {}) { return (this.events.get(`${loc}|${id}`) || []).filter((e) => !types || types.includes(e.type)); },
  };
};
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const openDraft = () => ({
  id: "d1", locationId: "LOC", contactId: "c1", status: "draft", channel: "sms",
  reply: "Yes, still interested.", propertyAddress: "12 Elm St", createdAt: iso(1000),
});

// Two stages of the pipeline are network — GHL and Claude. A client whose
// every call throws stops the run at the first of them, which is enough to
// test the front door without either.
const deadClient = { call: async () => { throw new Error("offline"); } };

test("a missing API key is refused before anything is spent", async () => {
  _resetJobs();
  await assert.rejects(
    () => startReply({ client: deadClient, locationId: "LOC", saved: {}, store: fakeStore(), contactId: "c1", message: "hi" }),
    /Anthropic API key required/
  );
  assert.equal(listJobs("LOC").length, 0);
});

test("an empty message is refused — there is nothing to reply to", async () => {
  _resetJobs();
  await assert.rejects(
    () => startReply({ client: deadClient, locationId: "LOC", saved: { aiApiKey: "k" }, store: fakeStore(), contactId: "c1", message: "  " }),
    /message required/
  );
});

test("the daily cap counts the store, not just memory", async () => {
  _resetJobs();
  const today = Array.from({ length: RA_DEFAULT_DAILY_CAP }, (_, i) => ({ id: `d${i}`, jobId: `ra-${i}`, locationId: "LOC", createdAt: iso(60_000), status: "sent" }));
  const store = fakeStore(today);
  assert.equal(await countToday({ store, locationId: "LOC" }), RA_DEFAULT_DAILY_CAP);
  const r = await startReply({ client: deadClient, locationId: "LOC", saved: { aiApiKey: "k" }, store, contactId: "c1", message: "hi" });
  assert.match(r.skipped, /daily cap reached \(60\/60\)/);
  assert.equal(r.job, null);
});

test("a lower cap in Settings is honoured, and yesterday doesn't count", async () => {
  _resetJobs();
  const store = fakeStore([
    { id: "a", jobId: "ra-a", locationId: "LOC", createdAt: iso(60_000), status: "sent" },
    { id: "b", jobId: "ra-b", locationId: "LOC", createdAt: iso(50 * 3600_000), status: "sent" },
  ]);
  assert.equal(await countToday({ store, locationId: "LOC" }), 1);
  const r = await startReply({ client: deadClient, locationId: "LOC", saved: { aiApiKey: "k", replyAgentDailyCap: 1 }, store, contactId: "c1", message: "hi" });
  assert.match(r.skipped, /\(1\/1\)/);
});

// The whole run, with the one paid stage stubbed. `ghl` is a client that
// answers a contact, no conversations, and records notes and tags.
function ghlStub() {
  const notes = [];
  const tags = [];
  const client = {
    call: async (path, opts = {}) => {
      if (/^\/contacts\/c1$/.test(path)) return { contact: { id: "c1", firstName: "Dana", lastName: "Reyes", tags: ["agent"] } };
      if (path.endsWith("/notes")) { notes.push(opts.body.body); return {}; }
      if (path.endsWith("/tags")) { tags.push([opts.method || "POST", opts.body.tags]); return {}; }
      if (path.startsWith("/conversations/search")) return { conversations: [] };
      throw new Error(`unexpected ${path}`);
    },
  };
  return { client, notes, tags };
}
const settle = () => new Promise((r) => setTimeout(r, 30));
const SAVED = { aiApiKey: "k", company: { signer: "Matt" }, replyAgentInstructions: "Sign as Matt." };

test("a drafting failure lands in the job and on the contact, not in the process", async () => {
  _resetJobs();
  const { client, notes } = ghlStub();
  const { job } = await startReply({
    client, locationId: "LOC", saved: SAVED, store: fakeStore(), contactId: "c1", message: "still interested?", channel: "sms",
    deps: { draft: async () => { throw new Error("Anthropic down"); } },
  });
  assert.ok(job);
  await settle();
  assert.equal(job.status, "error");
  assert.match(job.error, /Anthropic down/);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /could not be drafted — Anthropic down/);
});

test("a clean run saves the draft, tags the contact, and leaves the draft in a note", async () => {
  _resetJobs();
  const { client, notes, tags } = ghlStub();
  const store = fakeStore();
  store.listOffers = async () => OFFERS;
  let seen;
  const { job } = await startReply({
    client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "still interested in 12 Elm?", channel: "sms",
    deps: { draft: async (args) => { seen = args; return DRAFT; } },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(job.contactName, "Dana Reyes");
  assert.equal(job.intent, "question");
  // what the model was given
  assert.equal(seen.contact.name, "Dana Reyes");
  assert.equal(seen.signer, "Matt");
  // The saved playbook as Matt's notes; the fixed letter-of-intent rule every
  // agent draft carries is in the system message (2026-12-10).
  assert.equal(seen.instructions, "Sign as Matt.");
  assert.match(promptFor(seen).system, /LETTER OF INTENT[\s\S]*NWMLS forms/);
  assert.equal(seen.offers.count, 3);
  assert.match(seen.offers.text, /12 Elm St/);
  // what was saved
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.status, "draft");
  assert.equal(d.reply, DRAFT.reply);
  assert.equal(d.inbound, "still interested in 12 Elm?");
  assert.equal(d.autoSendable, true, d.flags.join(" · "));
  assert.deepEqual(d.flags, []);
  assert.equal(d.offersInContext, 3);
  // and what GHL saw
  assert.deepEqual(tags, [["POST", ["reply-draft"]]]);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /AI drafted a reply about 12 Elm St/);
  assert.match(notes[0], /Would have been safe to send on its own/);
  assert.match(notes[0], new RegExp(DRAFT.reply.replace(/[$()]/g, "\\$&")));
});

test("a counter is saved flagged, and the note says why", async () => {
  _resetJobs();
  const { client, notes } = ghlStub();
  const store = fakeStore();
  store.listOffers = async () => [{ id: "o1", ...OFFERS[0] }];   // a counter on a house we offered on
  const { job } = await startReply({
    client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "would you do 425k?",
    deps: { draft: async () => ({ ...DRAFT, intent: "counter", needsHuman: true, humanReason: "the agent named a higher number", counterAmount: 425000,
      // No partner (the invented-people check) and no "Got it" (the voice check): the counter alone.
      reply: "Let me look at 425k and get back to you this afternoon." }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.autoSendable, false);
  assert.match(d.flags[0], /a counter is a person's call/);
  assert.equal(d.counterAmount, 425000);
  assert.match(notes[0], /Needs you because: a counter is a person's call\nThe model notes: the agent named a higher number/);
});

// Walkthroughs, calls and times can never auto-send, so the draft was always
// a text nobody would send: 42 of them in the two weeks to 2026-09-12, one
// sent. What Matt needs is the fact, not a reply he has to read and bin.
test("a walkthrough, a call or a time gets a heads-up instead of a draft nobody would send", async () => {
  _resetJobs();
  const { client, notes } = ghlStub();
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "can we talk thursday?",
    deps: { draft: async () => ({ ...DRAFT, intent: "scheduling", reply: "Thursday works, what time suits you?",
      summary: "The agent wants to set a time to walk 12 Elm.", propertyAddress: "12 Elm St" }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.status, "handled");
  assert.equal(d.reply, "", "no half-written text sitting there to be sent by accident");
  assert.equal(d.autoSendable, false);
  assert.match(d.flags.join(" · "), /a scheduling is yours to answer/);
  assert.equal(d.summary, "The agent wants to set a time to walk 12 Elm.");
  assert.match(notes.join("\n"), /wants to set a time to walk 12 Elm/);
  assert.match(notes.join("\n"), /No reply was drafted/);
});

// The stand-down used to block only the SEND, so the model call was spent
// and the draft then went stale while Matt worked the thread himself. Now it
// bails before drafting — that is the whole point of the setting.
test("when a person is already in the thread, the bot stands down before spending a model call", async () => {
  _resetJobs();
  const notes = [];
  const ago = (ms) => new Date(Date.now() - ms).toISOString();
  const client = {
    call: async (path, opts = {}) => {
      if (/^\/contacts\/c1$/.test(path)) return { contact: { id: "c1", firstName: "Dana", lastName: "Reyes", tags: ["agent"] } };
      if (path.endsWith("/notes")) { notes.push(opts.body.body); return {}; }
      if (path.endsWith("/tags")) return {};
      if (path.startsWith("/conversations/search")) return { conversations: [{ id: "cv1" }] };
      if (/^\/conversations\/cv1\/messages/.test(path)) {
        return { messages: [
          { id: "m1", dateAdded: ago(9 * 60000), direction: "inbound", messageType: "TYPE_SMS", body: "any update?" },
          { id: "m2", dateAdded: ago(5 * 60000), direction: "outbound", messageType: "TYPE_SMS", body: "Yes, calling you in ten." },
        ] };
      }
      throw new Error(`unexpected ${path}`);
    },
  };
  let drafted = 0;
  const { job } = await startReply({
    client, locationId: "LOC", saved: SAVED, store: fakeStore(), contactId: "c1", message: "sounds good",
    deps: { draft: async () => { drafted++; return DRAFT; } },
  });
  await settle();
  assert.equal(job.status, "held", job.error);
  assert.match(job.heldReason, /you have the thread/);
  assert.equal(drafted, 0, "no model call at all — the point of the setting");
  assert.equal(notes.length, 0, "he is in the thread; a note about it is noise");
});

test("an intent that is not notify-only still gets a real draft", async () => {
  _resetJobs();
  const { client } = ghlStub();
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "still interested?",
    deps: { draft: async () => DRAFT },
  });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.status, "draft");
  assert.equal(d.reply, DRAFT.reply);
});

test("a made-up number is caught before anyone sees the draft", async () => {
  _resetJobs();
  const { client } = ghlStub();
  const store = fakeStore();
  store.listOffers = async () => OFFERS;
  const { job } = await startReply({
    client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "still interested?",
    deps: { draft: async () => ({ ...DRAFT, reply: "Yes — we can do $430,000 on 12 Elm." }) },
  });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.autoSendable, false);
  assert.match(d.flags.join(" · "), /\$430,000, which is not in the offer book/);
});

test("a second text supersedes the open draft rather than stacking up", async () => {
  _resetJobs();
  const { client } = ghlStub();
  const store = fakeStore([{ ...openDraft(), id: "old" }]);
  const { job } = await startReply({
    client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "also, any update?",
    deps: { draft: async () => DRAFT },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal((await store.getReplyDraft("old")).status, "superseded");
  const fresh = await store.getReplyDraft(job.draftId);
  assert.deepEqual(fresh.supersededIds, ["old"]);
  assert.equal((await store.listReplyDrafts("LOC", { status: "draft" })).length, 1);
  assert.equal(fresh.waitingSince, undefined, "a new text is a new wait");
});

// Mary S., 2026-11-09: the audit redrafted her one price-drop text
// every couple of days, and each new draft restarted the Needs Matt clock, so
// her card left the stage and came back a day later, three times.
test("a redraft of the same text keeps how long it has waited", async () => {
  _resetJobs();
  const { client } = ghlStub();
  const firstDraftAt = iso(2 * 86400000);
  const store = fakeStore([{ ...openDraft(), id: "old", inbound: "We dropped  the price to 480 this morning", createdAt: firstDraftAt }]);
  const { job } = await startReply({
    client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "We dropped the price to 480 this morning",
    deps: { draft: async () => DRAFT },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal((await store.getReplyDraft("old")).status, "superseded");
  assert.equal((await store.getReplyDraft(job.draftId)).waitingSince, firstDraftAt);
});

// 2026-11-09, Bend: the check-in re-answered one held text four times in
// twelve days. The draft it writes says it was the check-in's go, so the
// audit and the check-in know a second hold is a person's.
test("a reply the check-in wrote over their same text says so on the draft", async () => {
  _resetJobs();
  const { client } = ghlStub();
  const store = fakeStore([{ ...openDraft(), id: "old", inbound: "I can take a call at 9", createdAt: iso(2 * 86400000) }]);
  const { job } = await startReply({
    client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "I can take a call at 9", fromCheckIn: true,
    deps: { draft: async () => DRAFT },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal((await store.getReplyDraft(job.draftId)).fromCheckIn, true);
  const { job: theirs } = await startReply({
    client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "Actually, Thursday is better",
    deps: { draft: async () => DRAFT },
  });
  await settle();
  assert.equal((await store.getReplyDraft(theirs.draftId)).fromCheckIn, undefined, "their own new text is theirs");
});

test("small talk with nothing to say saves no draft and tags nothing", async () => {
  _resetJobs();
  const { client, notes, tags } = ghlStub();
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "👍",
    deps: { draft: async () => ({ ...DRAFT, intent: "small_talk", reply: "", summary: "A thumbs up." }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(job.draftId, null);
  assert.equal(notes.length, 0);
  assert.equal(tags.length, 0);
});

// "Ugly 😂😂 ok." (2026-10-02): the bot read it as small talk with nothing to
// say, wrote nothing anywhere, and the nightly audit — seeing a text with no
// reply and no draft — tried three nights running and then put it on Today as
// "drafting was tried 3 nights running and produced no reply".
test("a text the bot let go leaves a note saying so, with no words in it", async () => {
  _resetJobs();
  const { client } = ghlStub();
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "Ugly 😂😂 ok.",
    deps: { draft: async () => ({ ...DRAFT, intent: "small_talk", reply: "", summary: "A laugh." }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(job.draftId, null, "still no draft");
  const evs = await store.listContactEvents("LOC", "c1", { types: ["reply_not_needed"] });
  assert.equal(evs.length, 1);
  assert.equal(evs[0].data.intent, "small_talk");
  assert.equal(JSON.stringify(evs[0]).includes("Ugly"), false, "their words stay out of it");
});

test("'that was an auto dial' had nothing to say back, and sat on Today as a row because a tag had been stamped on the way", async () => {
  _resetJobs();
  const { client } = ghlStub();
  const store = fakeStore();
  const saved = { ...SAVED, conversationAi: { parties: { agent: { intentRules: { small_talk: { mode: "auto", actions: [{ type: "add_tags", tags: ["chatted"] }] } } } } } };
  const { job } = await startReply({
    client, locationId: "LOC", saved, store, contactId: "c1", message: "No worries that was an auto dial",
    deps: { draft: async () => ({ ...DRAFT, intent: "small_talk", reply: "", summary: "Nothing to answer." }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.deepEqual(d.actions.map((a) => [a.type, a.status]), [["add_tags", "done"]], "the tag still ran");
  assert.equal(d.status, "dismissed", "nothing to send and nothing to decide: it closes itself");
  assert.ok(d.flags.some((f) => /nothing to say back — not sent/.test(f)));
  assert.equal((await store.listReplyDrafts("LOC", { status: "draft" })).length, 0);

  // A suggestion waiting on a person keeps the row.
  _resetJobs();
  const store2 = fakeStore();
  const ask = { ...SAVED, conversationAi: { parties: { agent: { intentRules: { small_talk: { mode: "ask", actions: [{ type: "add_tags", tags: ["chatted"] }] } } } } } };
  const r2 = await startReply({
    client, locationId: "LOC", saved: ask, store: store2, contactId: "c1", message: "ok",
    deps: { draft: async () => ({ ...DRAFT, intent: "small_talk", reply: "", summary: "Nothing to answer." }) },
  });
  await settle();
  assert.equal((await store2.getReplyDraft(r2.job.draftId)).status, "draft");
});

/* ---------- acting on a draft ---------- */


test("send without the live gate previews and changes nothing", async () => {
  const store = fakeStore([openDraft()]);
  const sent = [];
  const client = { call: async (path, opts) => { sent.push([path, opts]); return {}; } };
  const r = await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", text: "edited", live: false });
  assert.equal(r.dryRun, true);
  assert.equal(r.preview.message, "edited");
  assert.equal(sent.length, 0);
  assert.equal((await store.getReplyDraft("d1")).status, "draft");
});

test("a live send goes out as SMS with the operator's text, and records the edit", async () => {
  const store = fakeStore([openDraft()]);
  const calls = [];
  const client = { call: async (path, opts) => { calls.push([path, opts]); return { messageId: "m1" }; } };
  const r = await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", text: "Yes — still interested, offer stands.", live: true });
  assert.equal(r.dryRun, false);
  const send = calls.find(([p]) => p === "/conversations/messages");
  assert.ok(send, "an SMS went through the conversations endpoint");
  assert.equal(send[1].body.type, "SMS");
  assert.equal(send[1].body.contactId, "c1");
  assert.equal(send[1].body.message, "Yes — still interested, offer stands.");
  const d = await store.getReplyDraft("d1");
  assert.equal(d.status, "sent");
  assert.equal(d.edited, true);
  assert.equal(d.sentText, "Yes — still interested, offer stands.");
  assert.equal(d.ghlMessageId, "m1");
  assert.ok(calls.some(([p, o]) => p.endsWith("/tags") && o.method === "DELETE"), "the reply-draft tag is cleared");
});

test("sending the first cold text writes outreach_sent — the ladder's trigger — and nothing else does", async () => {
  const open = { ...openDraft(), party: "agent", intent: "outreach_open", contactName: "Dana", inbound: "",
    outbound: { kind: "outreach_open", address: "9 Cold Creek Rd, Kent, WA" }, propertyAddress: "9 Cold Creek Rd, Kent, WA" };
  const store = fakeStore([open, { ...openDraft(), id: "d2", contactId: "c2" }]);
  const client = { call: async () => ({ messageId: "m1" }) };
  await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true });
  const ev = await store.listContactEvents("LOC", "c1", { types: ["outreach_sent"] });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].address, "9 Cold Creek Rd, Kent, WA");
  assert.equal(ev[0].dedupeKey, "outreach:c1:d1");
  assert.equal(ev[0].data.contactName, "Dana");
  // a plain reply leaves no such trace
  await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d2", live: true });
  assert.equal((await store.listContactEvents("LOC", "c2", { types: ["outreach_sent"] })).length, 0);
  // and a dry run of the cold open writes nothing
  const store2 = fakeStore([open]);
  await sendReplyDraft({ client, store: store2, locationId: "LOC", draftId: "d1", live: false });
  assert.equal((await store2.listContactEvents("LOC", "c1", { types: ["outreach_sent"] })).length, 0);
});

// 2026-10-14: a number we promised stays owed until one goes out — so the
// text that carries it has to say so.
test("a reply that sends our number keeps the number we promised; one that promises again keeps nothing", async () => {
  const priced = { ...openDraft(), party: "agent", inbound: "Any word on it?", reply: "Ran it. We'd be at 410k as-is, 14-day close.", propertyAddress: "12 Elm St, Renton, WA" };
  const again = { ...openDraft(), id: "d2", contactId: "c2", party: "agent", inbound: "Seller wants 480k", reply: "Got it, 480k. Let me run that by underwriting and get back to you with a number tomorrow." };
  const store = fakeStore([priced, again]);
  const client = { call: async () => ({ messageId: "m1" }) };
  await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true });
  const kept = await store.listContactEvents("LOC", "c1", { types: ["promise_kept"] });
  assert.equal(kept.length, 1);
  assert.equal(kept[0].data.by, "our_number");
  await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d2", live: true });
  assert.equal((await store.listContactEvents("LOC", "c2", { types: ["promise_kept"] })).length, 0);
  const made = await store.listContactEvents("LOC", "c2", { types: ["promise_made"] });
  assert.equal(made.length, 1);
  assert.equal(made[0].data.what, "number");
});

test("an email draft goes out as an email with the address as its subject", async () => {
  const store = fakeStore([{ ...openDraft(), channel: "email", reply: "First line.\n\nSecond <para>." }]);
  const calls = [];
  const client = { call: async (path, opts) => { calls.push([path, opts]); return {}; } };
  await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true });
  const send = calls.find(([p]) => p === "/conversations/messages");
  assert.equal(send[1].body.type, "Email");
  assert.equal(send[1].body.subject, "Re: 12 Elm St");
  assert.equal(send[1].body.html, "<p>First line.</p><p>Second &lt;para&gt;.</p>");
});

test("a draft can only be sent once, and only from its own location", async () => {
  const store = fakeStore([{ ...openDraft(), status: "sent" }]);
  const client = { call: async () => ({}) };
  await assert.rejects(() => sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true }), /already sent/);
  await assert.rejects(() => sendReplyDraft({ client, store: fakeStore([openDraft()]), locationId: "OTHER", draftId: "d1", live: true }), /no such draft/);
});

test("nothing to send is an error, not an empty text", async () => {
  const store = fakeStore([{ ...openDraft(), reply: "" }]);
  await assert.rejects(() => sendReplyDraft({ client: { call: async () => ({}) }, store, locationId: "LOC", draftId: "d1", text: "  ", live: true }), /nothing to send/);
});

test("dismiss closes the draft and clears the tag", async () => {
  const store = fakeStore([openDraft()]);
  const calls = [];
  const client = { call: async (path, opts) => { calls.push([path, opts]); return {}; } };
  const r = await dismissReplyDraft({ client, store, locationId: "LOC", draftId: "d1" });
  assert.equal(r.draft.status, "dismissed");
  assert.ok(calls.some(([p, o]) => p.endsWith("/tags") && o.method === "DELETE"));
  // idempotent
  const again = await dismissReplyDraft({ client, store, locationId: "LOC", draftId: "d1" });
  assert.equal(again.draft.status, "dismissed");
});

test("a person who says why they binned or changed a draft has it kept on the draft", async () => {
  const client = { call: async () => ({ messageId: "m1" }) };
  const store = fakeStore([openDraft(), { ...openDraft(), id: "d2" }, { ...openDraft(), id: "d3" }]);
  const gone = await dismissReplyDraft({ client, store, locationId: "LOC", draftId: "d1", reason: { code: "Wrong Tone", note: " too chipper " } });
  assert.equal(gone.draft.feedback.code, "wrong_tone");
  assert.equal(gone.draft.feedback.note, "too chipper");
  assert.equal(gone.draft.dismissedBy, "you");
  assert.ok(gone.draft.dismissedAt);
  // an edit carries its why
  const sent = await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d2", text: "Shorter.", live: true, reason: { code: "too_long" } });
  assert.equal(sent.draft.edited, true);
  assert.equal(sent.draft.feedback.code, "too_long");
  // no reason, or a nonsense one with no note, leaves no feedback at all
  const plain = await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d3", live: true, reason: { code: "nope" } });
  assert.equal(plain.draft.feedback, undefined);
});

/* ---------- the Conversation AI: parties, auto-send, actions ---------- */

import {
  holdReplyDraft, applyDraftAction, previewConversation, decideAutoSend, conversationConfig,
} from "./reply-agent.js";

const NOW = Date.parse("2026-09-04T17:30:00Z");   // 10:30 Pacific, inside the default window
const DEAL = {
  id: "o1", address: "2010 NE 54th St, Seattle, WA 98105", cashAmount: 420000,
  calc: { inputs: { arv: 600000, repairs: 40000 } },
  deal: { stage: "under_contract", contractPrice: 420000, assignmentFee: 25000, investors: [] },
};
function ghlStubFor(tags) {
  const notes = [];
  const tagCalls = [];
  const calls = [];
  const client = {
    call: async (path, opts = {}) => {
      calls.push([opts.method || "GET", path]);
      if (/^\/contacts\/c1$/.test(path) && !opts.method) return { contact: { id: "c1", firstName: "Sam", lastName: "Lee", tags } };
      if (/^\/contacts\/c1$/.test(path) && opts.method === "PUT") return { contact: {} };
      if (path.endsWith("/customFields") && !opts.method) return { customFields: [{ id: "f-sp", name: "Subject Property", fieldKey: "contact.subject_property" }] };
      if (path.endsWith("/notes")) { notes.push(opts.body.body); return {}; }
      if (path.endsWith("/tags")) { tagCalls.push([opts.method || "POST", opts.body.tags]); return {}; }
      if (path.startsWith("/conversations/search")) return { conversations: [] };
      if (path === "/conversations/messages") return { messageId: "m9" };
      if (path.includes("/workflow/")) return { succeeded: true };
      throw new Error(`unexpected ${path}`);
    },
  };
  return { client, notes, tags: tagCalls, calls };
}
const INVESTOR_DRAFT = {
  intent: "interested", confidence: "high", needsHuman: false, humanReason: "",
  reply: "It's at 445k, happy to send the package over.", summary: "Investor wants details on 2010 NE 54th.",
  propertyAddress: "2010 NE 54th St", counterAmount: 0,
};

test("an investor-tagged contact gets the deal book, and the fee never reaches the reply", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["investor-active"]);
  const store = fakeStore();
  store.listDeals = async () => [DEAL];
  // The reply offers the package, so the deal has one (2026-11-23: an offer
  // of a package nobody built waits for Matt).
  store.listDatarooms = async () => [{ id: "r1", locationId: "LOC", offerId: "o1", status: "active", kind: "deal", snapshot: {} }];
  let seen;
  const { job } = await startReply({
    client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "what's the price on 54th?",
    deps: { draft: async (args) => { seen = args; return INVESTOR_DRAFT; } },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(job.party, "investor");
  assert.equal(job.partySource, "tags");
  assert.equal(seen.party, "investor");
  assert.match(seen.context.text, /buyer price \$445,000/);
  assert.equal(seen.context.text.includes("$25,000"), false);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.party, "investor");
  assert.equal(d.autoSendable, true, d.flags.join(" · "));
  assert.equal(d.contextSummary.matchingDeals, 1);
});

test("an investor reply that names our fee or contract price is flagged even if they said it first", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["investor"]);
  const store = fakeStore();
  store.listDeals = async () => [DEAL];
  const { job } = await startReply({
    client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "is your fee 25k?",
    deps: { draft: async () => ({ ...INVESTOR_DRAFT, reply: "Yes, our fee is $25,000 on top of the $420,000 contract." }) },
  });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.autoSendable, false);
  assert.match(d.flags.join(" · "), /names \$25,000, \$420,000, which is our contract price or assignment fee/);
});

const AUTO_SAVED = {
  ...SAVED,
  conversationAi: { parties: { agent: { autoSend: { enabled: true, intents: ["question", "status_check"] } } } },
};

test("an allowlisted intent on an auto-send party is scheduled a few minutes out, and the note says so", async () => {
  _resetJobs();
  const { client, notes } = ghlStubFor(["agent"]);
  const store = fakeStore();
  store.listOffers = async () => OFFERS;
  const { job } = await startReply({
    client, locationId: "LOC", saved: AUTO_SAVED, store, contactId: "c1", message: "still interested?", sendsEnabled: true,
    deps: { draft: async () => DRAFT, now: () => NOW, random: () => 0 },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.status, "scheduled");
  // "still interested?" is a quick intent: the quick band's floor (45s), not the default band's (120s).
  assert.equal(d.sendAt, "2026-09-04T17:30:45.000Z", "now + the quick band's minimum delay");
  assert.equal(d.autoSend.decided, true);
  assert.equal(job.scheduledFor, d.sendAt);
  assert.match(notes[0], /will send it itself at/);
});

// Kyle R., 2026-10-10: he said we'd already given him our number and asked
// what the miscommunication was. The bot answered by itself and asked for
// the address a third time.
test("when an agent sounds confused or fed up with us, the reply waits for you", async () => {
  for (const message of [
    "You already sent me a number, like I said. Not sure what the miscommunication is",
    "I thought you already said you were at 400",
    "Like I already told you, it's turnkey",
    "Did you even read my last text?",
  ]) {
    _resetJobs();
    const { client } = ghlStubFor(["agent"]);
    const store = fakeStore();
    store.listOffers = async () => OFFERS;
    const { job } = await startReply({
      client, locationId: "LOC", saved: AUTO_SAVED, store, contactId: "c1", message, sendsEnabled: true,
      deps: { draft: async () => DRAFT, now: () => NOW, random: () => 0 },
    });
    await settle();
    assert.equal(job.status, "done", job.error);
    const d = await store.getReplyDraft(job.draftId);
    assert.equal(d.status, "draft", message);
    assert.equal(d.autoSend.decided, false);
    assert.match(d.autoSend.reason, /confused|already told us/);
  }
});

// 2026-10-14: about 17 agents offered to work with us on terms — a
// list-back, being our buyer's agent, a referral fee, their wholesale list,
// buying themselves — and the bot answered "keep me in mind" on its own.
// The terms are Matt's to answer.
const runPartner = async (message, draft = { ...DRAFT, reply: "Sounds good, keep me in mind!" }) => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  store.listOffers = async () => OFFERS;
  const asked = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: AUTO_SAVED, store, contactId: "c1", message, sendsEnabled: true,
    deps: { draft: async (args) => { asked.push(args); return draft; }, now: () => NOW, random: () => 0 },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  const events = await store.listContactEvents("LOC", "c1");
  return { d, events, asked };
};

test("an agent asking if we do list-backs gets held for Matt with a partner row, not 'keep me in mind'", async () => {
  const { d, events, asked } = await runPartner("Do you do list backs? I'm an agent, let's chat more tomorrow");
  assert.equal(d.status, "draft", "held, never scheduled");
  assert.equal(d.autoSend.decided, false);
  assert.match(d.autoSend.reason, /^needs a person: they asked about a list-back/);
  assert.equal(d.needsHuman, true);
  assert.equal(d.gateClean, false, "the nightly audit never releases it");
  assert.deepEqual({ kind: d.partnerTerms.kind, phrase: d.partnerTerms.phrase }, { kind: "list_back", phrase: "Do you do list backs?" });
  // The draft was told to answer the offer, not brush it off.
  assert.match(asked[0].context.text, /PARTNER TERMS: they asked whether we give the listing back/);
  assert.match(asked[0].context.text, /Never "keep me in mind"/);
  const row = events.find((e) => e.type === "partner_terms");
  assert.deepEqual(row.data, { kind: "list_back", phrase: "Do you do list backs?", kinds: ["list_back"], addToBuyers: false });
  assert.equal(events.some((e) => e.type === "investor_minded"), false, "an agent asking for a list-back isn't an investor");
});

// Matt, 2026-11-04: "We definitely do work with buyer's agents … we have them
// be our buyer representation. That's part of why people set us up as a
// deal." An agent offering to represent us gets that yes from the bot, in the
// same message; only money and the other terms wait for him.
test("an agent who offers to represent us as our buyer's agent gets a yes that sends itself", async () => {
  const { d, events, asked } = await runPartner("As a co-signer, I represent you. I can be your buyer's agent on this one",
    { ...DRAFT, reply: "Yes, that works. You can represent us and write it up on NWMLS forms for us to sign." });
  assert.equal(d.status, "scheduled", "not held for Matt");
  assert.notEqual(d.needsHuman, true);
  assert.equal(d.partnerTerms, undefined, "no partner-terms hold on the draft");
  assert.match(asked[0].context.text, /BUYER'S AGENT: they offered to represent us/);
  assert.doesNotMatch(asked[0].context.text, /A person reads this one before it goes/);
  const row = events.find((e) => e.type === "partner_terms");
  assert.equal(row.data.kind, "buyer_agent");
  assert.equal(row.data.answered, true, "recorded as answered, so the Desk raises no 'yours to answer' row");
});

test("an agent who offers to represent us and asks about our commission is still held for Matt", async () => {
  const { d } = await runPartner("Happy to be your buyer's agent. Would you be paying my buyer agent commission?");
  assert.equal(d.status, "draft");
  assert.equal(d.needsHuman, true);
  assert.deepEqual(d.partnerTerms.kinds, ["buyer_agent", "referral_fee"]);
});

test("an agent who says they'd pay an assignment fee is investor-minded and flagged for the buyer list", async () => {
  const { d, events } = await runPartner("Nothing now. Anything you got offered that didn't work for you? I can pay a 10k assignment if the deal pencils out");
  assert.equal(d.status, "draft");
  assert.equal(d.partnerTerms.kind, "investor_buyer");
  assert.equal(events.find((e) => e.type === "partner_terms").data.addToBuyers, true);
  const minded = events.find((e) => e.type === "investor_minded");
  assert.ok(minded, "the investor-minded path records them");
  assert.equal(minded.dedupeKey, "investor_minded:c1", "once per agent, the same key the reply's own read uses");
});

// 2026-11-09: an agent asked for our deals for the fourth time and the bot
// told him there was nothing, with three deals live. Asking for our deals is
// buying, and Matt answers it.
test("an agent who asks if we have deals to assign is held for Matt, not told nothing's on the shelf", async () => {
  const { d, events } = await runPartner("No luck on that one. Do you have any other deals you're looking to assign?",
    { ...DRAFT, reply: "All quiet on our end for now, I'll keep you posted." });
  assert.equal(d.status, "draft", "held, never scheduled");
  assert.equal(d.needsHuman, true);
  assert.equal(d.partnerTerms.kind, "investor_buyer");
  assert.match(d.autoSend.reason, /they said they buy/);
  assert.equal(events.find((e) => e.type === "partner_terms").data.addToBuyers, true);
});

test("a plain 'I'll keep you in mind' raises nothing", async () => {
  const { d, events, asked } = await runPartner("Nothing right now but I'll keep you in mind!", { ...DRAFT, reply: "Thanks, talk soon." });
  assert.equal(d.status, "scheduled", "an ordinary reply still sends itself");
  assert.equal(d.partnerTerms, undefined);
  assert.equal(events.some((e) => e.type === "partner_terms"), false);
  assert.doesNotMatch(asked[0].context.text || "", /PARTNER TERMS/);
});

test("evaluateReplyGates holds any reply carrying partner terms, whatever its intent", () => {
  const g = gate({ intent: "question", reply: "Happy to work together.", partnerTerms: { kind: "referral_fee", phrase: "What are your referral fees like?" } });
  assert.equal(g.ok, false);
  assert.equal(g.clean, false, "not a lock a guard may open");
  assert.match(g.flags.join(" · "), /they asked about a referral fee or a commission — partner terms are yours to answer/);
  assert.equal(gate({ intent: "question", reply: "Happy to work together." }).ok, true);
  assert.equal(gate({ intent: "question", reply: "Thanks!", partnerTerms: { kind: "list_back" } }, { party: "investor" }).flags.some((f) => /partner terms/.test(f)), false, "an investor's buying talk is not an agent's terms");
});

test("with sends off on the broker nothing is scheduled, and the draft says why", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: AUTO_SAVED, store, contactId: "c1", message: "still interested?", sendsEnabled: false,
    deps: { draft: async () => ({ ...DRAFT, reply: "Yes, still interested." }) },
  });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.status, "draft");
  assert.equal(d.autoSend.decided, false);
  assert.match(d.autoSend.reason, /CARD_SENDS_ENABLED/);
});

test("decideAutoSend names the first switch that is off", () => {
  const ok = { ok: true, flags: [] };
  const cfg = conversationConfig(AUTO_SAVED);
  assert.deepEqual(decideAutoSend({ gate: ok, party: "agent", intent: "question", config: cfg, sendsEnabled: true }), { send: true, code: "", reason: "" });
  // The code is what the counter band keys on, so each refusal has to carry
  // its own — a draft held for one reason must never be released by a guard
  // that answers a different one.
  assert.equal(decideAutoSend({ gate: ok, party: "agent", intent: "counter", config: cfg, sendsEnabled: true }).code, "never_auto");
  assert.equal(decideAutoSend({ gate: ok, party: "agent", intent: "rejection", config: cfg, sendsEnabled: true }).code, "not_allowlisted");
  assert.equal(decideAutoSend({ gate: ok, party: "agent", intent: "question", config: cfg, sendsEnabled: false }).code, "sends_off");
  assert.equal(decideAutoSend({ gate: { ok: false, flags: ["x"] }, party: "agent", intent: "counter", config: cfg, sendsEnabled: true }).code, "gates");
  assert.match(decideAutoSend({ gate: ok, party: "agent", intent: "rejection", config: cfg, sendsEnabled: true }).reason, /not on the agent auto-send list/);
  assert.match(decideAutoSend({ gate: ok, party: "investor", intent: "question", config: cfg, sendsEnabled: true }).reason, /auto-send is off for investors/);
  assert.match(decideAutoSend({ gate: ok, party: "agent", intent: "question", channel: "email", config: cfg, sendsEnabled: true }).reason, /email replies don't auto-send/);
  assert.match(decideAutoSend({ gate: { ok: false, flags: ["the model was only low confidence"] }, party: "agent", intent: "question", config: cfg, sendsEnabled: true }).reason, /needs a person: the model was only low/);
  assert.match(decideAutoSend({ gate: ok, party: "unknown", intent: "question", config: cfg, sendsEnabled: true }).reason, /unknown contact never/);
});

test("a new text supersedes a scheduled reply too — the conversation moved on", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore([{ ...openDraft(), id: "sched", status: "scheduled", sendAt: "2026-09-04T17:40:00Z" }]);
  const { job } = await startReply({
    client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "actually never mind",
    deps: { draft: async () => DRAFT },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const old = await store.getReplyDraft("sched");
  assert.equal(old.status, "superseded");
  assert.equal(old.sendAt, null);
});

test("hold turns a scheduled reply back into a draft that waits for a person", async () => {
  const store = fakeStore([{ ...openDraft(), status: "scheduled", sendAt: "2026-09-04T17:40:00Z", autoSend: { decided: true, reason: "" } }]);
  const r = await holdReplyDraft({ store, locationId: "LOC", draftId: "d1" });
  assert.equal(r.draft.status, "draft");
  assert.equal(r.draft.sendAt, null);
  assert.ok(r.draft.heldAt);
  assert.match(r.draft.flags.join(" · "), /held by you/);
  assert.equal(r.draft.autoSend.decided, false);
  const again = await holdReplyDraft({ store, locationId: "LOC", draftId: "d1" });
  assert.equal(again.draft.status, "draft", "idempotent");
});

test("the scheduler's send goes out as written, marks it auto-sent, and leaves a note", async () => {
  const store = fakeStore([{ ...openDraft(), status: "sending", sendingAt: new Date().toISOString(), party: "agent", intent: "question" }]);
  const calls = [];
  const client = { call: async (path, opts) => { calls.push([path, opts]); return { messageId: "m1" }; } };
  const r = await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true, auto: true });
  assert.equal(r.draft.status, "sent");
  assert.equal(r.draft.autoSent, true);
  assert.equal(r.draft.edited, false);
  const sms = calls.find(([p]) => p === "/conversations/messages");
  assert.equal(sms[1].body.message, "Yes, still interested.");
  const noteCall = calls.find(([p]) => p.endsWith("/notes"));
  assert.match(noteCall[1].body.body, /sent this reply itself/);
});

test("a contact with no agent or investor tag holds with a note and no draft", async () => {
  _resetJobs();
  const { client, notes, tags } = ghlStubFor(["lead"]);
  const store = fakeStore();
  let called = false;
  const { job } = await startReply({
    client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "hey",
    deps: { draft: async () => { called = true; return DRAFT; } },
  });
  await settle();
  assert.equal(job.status, "held");
  assert.equal(job.party, "unknown");
  assert.equal(called, false, "no Claude call for a contact we can't place");
  assert.equal(job.draftId, null);
  assert.equal(tags.length, 0);
  assert.match(notes[0], /none of the tags/);
});

test("with unknown set to generic, an untagged contact still gets a careful draft that never auto-sends", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["lead"]);
  const store = fakeStore();
  const saved = { ...AUTO_SAVED, conversationAi: { ...AUTO_SAVED.conversationAi, routing: { unknown: "generic", genericInstructions: "Be brief." } } };
  let seen;
  const { job } = await startReply({
    client, locationId: "LOC", saved, store, contactId: "c1", message: "hey", sendsEnabled: true,
    deps: { draft: async (args) => { seen = args; return { ...DRAFT, reply: "Hi, what can I help with?" }; } },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(seen.party, "unknown");
  assert.equal(seen.instructions, "Be brief.");
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.party, "unknown");
  assert.equal(d.status, "draft");
  assert.match(d.autoSend.reason, /unknown contact never auto-sends/);
});

test("an auto rule fires on a confident read; an ask rule waits on the row; a person can apply it", async () => {
  _resetJobs();
  const { client, tags } = ghlStubFor(["investor"]);
  const store = fakeStore();
  store.listDeals = async () => [DEAL];
  const saved = {
    ...SAVED,
    conversationAi: { parties: { investor: { intentRules: {
      interested: { mode: "auto", actions: [{ type: "add_tags", tags: ["hot-investor"] }, { type: "add_to_workflow", workflowId: "wf1", workflowName: "Investor follow-up" }] },
      passing: { mode: "ask", actions: [{ type: "remove_tags", tags: ["hot-investor"] }] },
    } } } },
  };
  const { job } = await startReply({
    client, locationId: "LOC", saved, store, contactId: "c1", message: "send me 54th",
    deps: { draft: async () => INVESTOR_DRAFT },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.deepEqual(d.actions.map((a) => [a.type, a.mode, a.status]), [["add_tags", "auto", "done"], ["add_to_workflow", "auto", "done"]]);
  assert.ok(tags.some(([m, t]) => m === "POST" && t.includes("hot-investor")));

  // now a pass, medium confidence: nothing fires, one suggestion waits
  _resetJobs();
  const { job: j2 } = await startReply({
    client, locationId: "LOC", saved, store, contactId: "c1", message: "gonna pass",
    deps: { draft: async () => ({ ...INVESTOR_DRAFT, intent: "passing", confidence: "medium", reply: "Understood — thanks for looking." }) },
  });
  await settle();
  const d2 = await store.getReplyDraft(j2.draftId);
  assert.deepEqual(d2.actions.map((a) => [a.type, a.mode, a.status]), [["remove_tags", "ask", "pending"]]);
  const before = tags.length;
  const r = await applyDraftAction({ client, store, locationId: "LOC", draftId: d2.id, actionId: d2.actions[0].id });
  assert.equal(r.action.status, "applied");
  assert.equal(tags.length, before + 1);
  assert.deepEqual(tags[tags.length - 1], ["DELETE", ["hot-investor"]]);
  await assert.rejects(() => applyDraftAction({ client, store, locationId: "LOC", draftId: d2.id, actionId: d2.actions[0].id }), /already applied/);
});

test("a preview runs the whole pipeline and writes nothing anywhere", async () => {
  const { client, calls } = ghlStubFor(["agent"]);
  const store = fakeStore();
  store.listOffers = async () => OFFERS;
  let created = 0;
  store.createReplyDraft = async () => { created++; throw new Error("must not persist"); };
  const r = await previewConversation({
    client, locationId: "LOC", saved: AUTO_SAVED, store, contactId: "c1", message: "still interested in 12 Elm?", sendsEnabled: true,
    deps: { draft: async () => DRAFT, random: () => 0 }, now: NOW,
  });
  assert.equal(r.party, "agent");
  assert.equal(r.held, false);
  assert.equal(r.draft.reply, DRAFT.reply);
  assert.equal(r.gate.ok, true);
  assert.equal(r.autoSend.would, true);
  assert.equal(r.autoSend.sendAt, "2026-09-04T17:30:45.000Z", "a quick intent: the quick band floor");
  assert.match(r.context.text, /12 Elm St/);
  assert.equal(created, 0);
  assert.equal(calls.some(([m]) => m !== "GET"), false, "no POST/PUT/DELETE reached GHL");
});

test("a preview can be run on a typed thread with no contact at all", async () => {
  const r = await previewConversation({
    client: { call: async () => { throw new Error("should not be called"); } }, locationId: "LOC", saved: SAVED, store: fakeStore(),
    message: "what's your fee?", fakeParty: "investor", fakeThread: [{ dir: "US", text: "Have a deal on 54th." }, { dir: "THEM", text: "what's the price" }],
    deps: { draft: async (args) => ({ ...INVESTOR_DRAFT, reply: `The price is the price — ${args.transcript.includes("THEM sms: what's the price") ? "ok" : "no thread"}.` }) },
  });
  assert.equal(r.party, "investor");
  assert.equal(r.partySource, "try-it");
  assert.match(r.draft.reply, /ok\.$/);
});

test("a test on a real contact carries their real thread, then the typed turns", async () => {
  const client = {
    call: async (path, opts = {}) => {
      if (/^\/contacts\/c1$/.test(path)) return { contact: { id: "c1", firstName: "Dana", tags: ["agent"] } };
      if (path.startsWith("/conversations/search")) return { conversations: [{ id: "cv1" }] };
      if (path.startsWith("/conversations/cv1/messages")) {
        return { messages: [{ id: "m1", type: "TYPE_SMS", direction: "inbound", body: "earlier real text", dateAdded: new Date().toISOString() }] };
      }
      throw new Error(`unexpected ${path}`);
    },
  };
  let seen;
  const r = await previewConversation({
    client, locationId: "LOC", saved: SAVED, store: fakeStore(), contactId: "c1", message: "and now?",
    fakeThread: [{ dir: "THEM", text: "typed turn one" }, { dir: "US", text: "our typed answer" }],
    deps: { draft: async (args) => { seen = args; return DRAFT; } },
  });
  assert.equal(r.party, "agent");
  const real = seen.transcript.indexOf("earlier real text");
  const typed = seen.transcript.indexOf("THEM sms: typed turn one");
  assert.ok(real >= 0 && typed > real, "real first, typed after");
  assert.match(seen.transcript, /US sms: our typed answer/);
});

/* ---------- the GHL bots, consolidated: opt-out, photos, classify, carrier style ---------- */

import { scrubReply, classifyParty } from "./reply-agent.js";
import { starterConfig, detectOptOut } from "./shared/conversation-ai.js";

// The starter with its debounce off: these tests settle in 30ms, and the
// debounce has a test of its own.
const STARTER_RAW = starterConfig({ signer: "Matt Shepherd" });
const STARTER_SAVED = { ...SAVED, conversationAi: { ...STARTER_RAW, autoSend: { ...STARTER_RAW.autoSend, debounceSec: 0 } } };
// The model writes the check-in (pulse mode "ai"); by default since
// 2026-10-17 the plain one is Matt's fixed text (shared/standard-texts.js).
const MODEL_CHECKIN_SAVED = { ...STARTER_SAVED, outreachAutopilot: { pulse: { mode: "ai" } } };

test("STOP gets silence and the tags, no model call, and cancels anything counting down", async () => {
  _resetJobs();
  const { client, notes, tags } = ghlStubFor(["agent"]);
  const store = fakeStore([{ ...openDraft(), id: "sched", status: "scheduled", sendAt: "2026-09-04T17:40:00Z" }]);
  let called = false;
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: "STOP texting me",
    deps: { draft: async () => { called = true; return DRAFT; } },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(called, false, "no Claude call for an opt-out");
  assert.equal(job.intent, "opt_out");
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.status, "handled");
  assert.equal(d.reply, "");
  assert.deepEqual(d.actions.map((a) => [a.type, a.status]), [["add_tags", "done"]]);
  assert.ok(tags.some(([m, t]) => m === "POST" && t.includes("stop bot") && t.includes("dnc")));
  assert.equal((await store.getReplyDraft("sched")).status, "superseded");
  assert.match(notes[0], /opt-out/);
  assert.match(notes[0], /No reply was sent/);
  assert.equal(notes.length, 1);
});

test("the model reading an opt-out the keywords missed ends the same way", async () => {
  _resetJobs();
  const { client, tags } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: "lose my number pal",
    deps: { draft: async () => ({ ...DRAFT, intent: "opt_out", reply: "Understood.", summary: "Angry; wants no more texts." }) },
  });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.status, "handled");
  assert.equal(d.reply, "", "the model's goodbye is dropped — an opt-out gets silence");
  assert.ok(tags.some(([m, t]) => m === "POST" && t.includes("dnc")));
});

test("the opt-out keywords are strict about where a word sits", () => {
  const o = starterConfig().optOut;
  assert.equal(detectOptOut("STOP", o), true);
  assert.equal(detectOptOut("please stop by the office tomorrow", o), false);
  assert.equal(detectOptOut("cancelled the listing", o), false);
  assert.equal(detectOptOut("this is the wrong number", o), true);
  assert.equal(detectOptOut("don't text me again", o), true);
  assert.equal(detectOptOut("", o), false);
  assert.equal(detectOptOut("STOP", { ...o, enabled: false }), false);
});

test("a bare photo gets the canned line and no model call", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  let called = false;
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: "", attachments: 2,
    deps: { draft: async () => { called = true; return DRAFT; } },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(called, false);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.intent, "media");
  assert.equal(d.reply, "Thanks for the pics.");
  assert.equal(d.autoSendable, true, d.flags.join(" · "));
  assert.equal(d.attachments, 2);
});

test("an empty message with no attachment is still refused", async () => {
  _resetJobs();
  await assert.rejects(
    () => startReply({ client: deadClient, locationId: "LOC", saved: STARTER_SAVED, store: fakeStore(), contactId: "c1", message: "", attachments: 0 }),
    /message required/
  );
});

test("an untagged contact is placed by the words, and stamped so the tags decide next time", async () => {
  _resetJobs();
  const { client, tags } = ghlStubFor(["lead"]);
  const store = fakeStore();
  store.listDeals = async () => [DEAL];
  let seen;
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: "is 54th still available? cash buyer here",
    deps: {
      classify: async (args) => { seen = args; return { party: "investor", confidence: "high", reason: "cash buyer asking about a marketed property" }; },
      draft: async () => INVESTOR_DRAFT,
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(job.party, "investor");
  assert.equal(job.partySource, "classified");
  assert.match(seen.message, /54th/);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.classified.party, "investor");
  assert.equal(d.actions[0].type, "add_tags");
  assert.deepEqual(d.actions[0].tags, ["investor"], "the party's first plain tag");
  assert.equal(d.actions[0].status, "done");
  assert.ok(tags.some(([m, t]) => m === "POST" && t.includes("investor")));
  assert.match(d.contextSummary && JSON.stringify(d.contextSummary), /matchingDeals/, "the investor book was loaded after the classification");
});

test("a low-confidence classification stays unknown and gets the generic clarifying reply", async () => {
  _resetJobs();
  const { client, tags } = ghlStubFor(["lead"]);
  const store = fakeStore();
  let seen;
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: "hey", sendsEnabled: true,
    deps: {
      classify: async () => ({ party: "agent", confidence: "low", reason: "could be anyone" }),
      draft: async (args) => { seen = args; return { ...DRAFT, reply: "Hey, is this about a listing you have, or are you looking to pick one up?" }; },
    },
  });
  await settle();
  assert.equal(job.party, "unknown");
  assert.match(seen.instructions, /ONE natural question/);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.status, "draft");
  assert.match(d.autoSend.reason, /unknown contact never/);
  assert.equal(tags.filter(([m, t]) => m === "POST" && !t.includes("reply-draft")).length, 0, "no party tag stamped");
});

test("carrier-unsafe drafts hold: a dollar sign, a link, or too many characters", () => {
  const style = starterConfig().style;
  const g = (reply) => evaluateReplyGates({ draft: { ...DRAFT, reply }, allowedAmounts: [410000], style });
  assert.match(g("Our $410,000 offer stands.").flags.join(" · "), /dollar sign in a text/);
  assert.match(g("See https://example.com/deal for details.").flags.join(" · "), /link in a text/);
  assert.match(g("x".repeat(301)).flags.join(" · "), /301 characters is too long/);
  assert.equal(g("Our 410k offer stands.").ok, true);
  assert.equal(evaluateReplyGates({ draft: { ...DRAFT, reply: "Our $410,000 offer stands." }, allowedAmounts: [410000], style, channel: "email" }).ok, true, "email is not a text");
});

test("em dashes are scrubbed from a draft, and the tag rules from the starter fire on a tier read", async () => {
  assert.equal(scrubReply("Got it — appreciate it — talk soon.", { noEmDashes: true }), "Got it, appreciate it, talk soon.");
  assert.equal(scrubReply("— leading and trailing —", { noEmDashes: true }), "leading and trailing");
  assert.equal(scrubReply("keep — this", { noEmDashes: false }), "keep — this");

  _resetJobs();
  const { client, tags } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: "yeah 12 Elm needs a full reno, seller wants out by October",
    deps: { draft: async () => ({ ...DRAFT, intent: "deal_available", reply: "Got it. Let me run this address by my underwriting team today and see if we can get back to you with an offer.", propertyAddress: "12 Elm St" }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.deepEqual(d.actions.map((a) => [a.type, a.tags || a.key, a.status]), [
    ["add_tags", ["tier-1"], "done"], ["remove_tags", ["tier-2", "tier-3"], "done"],
    // No underwriter is wired in this stub; the rule still tried, and said so.
    ["start_underwrite", undefined, "failed"],
  ]);
  // Subject Property is filed by the pipeline now, not by an intent rule, so
  // it lands on every agent message that names a property rather than only on
  // a tier-1 read.
  assert.ok(d.profileUpdates?.learned?.includes("subject property: 12 Elm St"),
    `the address the agent named aims the underwriter — got ${JSON.stringify(d.profileUpdates)}`);
  assert.ok(tags.some(([m, t]) => m === "POST" && t.includes("tier-1")));
  assert.ok(tags.some(([m, t]) => m === "DELETE" && t.includes("tier-2")));
});

test("the classifier is wired through the same API shape as the drafter", () => {
  assert.equal(typeof classifyParty, "function");
});

/* ---------- the gap review: hands off, catch-all, debounce, memory ---------- */

import { mergeFacts, lastOutbound, humanHasThread, applyProfileUpdates, countTodayForContact } from "./reply-agent.js";

const STARTER_NOW = STARTER_SAVED;
// Automatic pricing on (it is off until a person turns it on).
const PRICING_ON = { ...STARTER_SAVED, autoPricing: { enabled: true } };

test("a contact carrying the bot-off tag is left alone: no draft, no note", async () => {
  _resetJobs();
  const { client, notes } = ghlStubFor(["agent", "stop bot"]);
  let called = false;
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_NOW, store: fakeStore(), contactId: "c1", message: "still interested?",
    deps: { draft: async () => { called = true; return DRAFT; } },
  });
  await settle();
  assert.equal(job.status, "held");
  assert.match(job.heldReason, /bot is off.*stop bot/);
  assert.equal(called, false);
  assert.equal(notes.length, 0);
});

test("an estate attorney who answers our note is Matt's: no draft, even with an agent tag or an offer in the book, and their sequence stops", async () => {
  for (const tags of [["gatekeeper", "gatekeeper-probate-attorney"], ["agent", "gatekeeper-title"]]) {
    _resetJobs();
    const { client } = ghlStubFor(tags);
    const store = fakeStore();
    store.listOffers = async () => [{ id: "o1", contactId: "c1", address: "12 Elm St" }];
    let called = false;
    const { job } = await startReply({
      client, locationId: "LOC", saved: STARTER_NOW, store, contactId: "c1", message: "Thanks Matt, the PR may want a number on the Elm St house",
      deps: { draft: async () => { called = true; return DRAFT; } },
    });
    await settle();
    assert.equal(job.status, "held", tags.join(","));
    assert.match(job.heldReason, /gatekeeper/);
    assert.equal(called, false, "the model is never asked");
    const evs = await store.listContactEvents("LOC", "c1", { types: ["gatekeeper_replied"] });
    assert.equal(evs.length, 1);
    assert.equal(evs[0].party, "gatekeeper");
  }
});

test("the agent on a property you have under contract is yours, not the bot's", async () => {
  _resetJobs();
  const { client, notes } = ghlStubFor(["agent"]);
  const store = fakeStore();
  store.listOffers = async () => [{ id: "o1", address: "22018 76th Ave W", deal: { stage: "under_contract" } }];
  let called = false;
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_NOW, store, contactId: "c1", message: "hey, quick question on the closing",
    deps: { draft: async () => { called = true; return DRAFT; } },
  });
  await settle();
  assert.equal(job.status, "held");
  assert.match(job.heldReason, /22018 76th Ave W under contract with them/);
  assert.equal(called, false, "not even drafted — nothing to spend a model call on");
  assert.equal(notes.length, 0);

  // Once the file closes, they are a lead again like anyone else.
  _resetJobs();
  const closed = fakeStore();
  closed.listOffers = async () => [{ id: "o1", address: "22018 76th Ave W", deal: { stage: "closed" } }];
  const r = await startReply({
    client, locationId: "LOC", saved: STARTER_NOW, store: closed, contactId: "c1", message: "got another one for you",
    deps: { draft: async () => DRAFT },
  });
  await settle();
  assert.notEqual(r.job.status, "held");
});

test("the bot works evaluating buyers and stops at the one who signs", async () => {
  const { client } = ghlStubFor(["investor"]);
  const investors = [];
  const storeFor = () => {
    const st = fakeStore();
    st.listDeals = async () => [{ id: "o1", address: "22018 76th Ave W", deal: { stage: "under_contract", investors } }];
    return st;
  };
  const send = async (message) => {
    _resetJobs();
    const r = await startReply({
      client, locationId: "LOC", saved: STARTER_NOW, store: storeFor(), contactId: "c1", message,
      deps: { draft: async () => DRAFT },
    });
    await settle();
    return r.job;
  };

  // Nobody has linked them: this is the blast landing.
  assert.notEqual((await send("yeah I'm interested, send it over")).status, "held");

  // link_deal_evaluating has put them on the deal. Evaluating is a pipeline,
  // not a handoff — the bot keeps working them toward a walkthrough.
  investors.push({ contactId: "c1", status: "evaluating" });
  assert.notEqual((await send("what's the ARV on that again?")).status, "held");

  // They sign. From here it is paperwork, and the bot has nothing to add.
  investors[0].status = "committed";
  const signed = await send("when do we close?");
  assert.equal(signed.status, "held");
  assert.match(signed.heldReason, /buyer on your live deal at 22018 76th Ave W/);

  // They pass instead, and they are in the pool for the next deal.
  investors[0].status = "passed";
  assert.notEqual((await send("anything else in that pocket?")).status, "held");
});

test("an agent reply with no fit lands in Tier 3 — unless they already have a tier", async () => {
  _resetJobs();
  const { client, tags } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_NOW, store, contactId: "c1", message: "who is this?",
    deps: { draft: async () => ({ ...DRAFT, intent: "other", confidence: "medium", reply: "It's Matt, I buy homes that need work around Renton. Anything sitting on your side?" }) },
  });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.deepEqual(d.actions.map((a) => [a.type, a.tags, a.status, a.why]), [["add_tags", ["tier-3"], "done", "no rule matched"]]);
  assert.ok(tags.some(([m, t]) => m === "POST" && t.includes("tier-3")));

  _resetJobs();
  const { client: c2, tags: t2 } = ghlStubFor(["agent", "tier-1"]);
  const store2 = fakeStore();
  const { job: j2 } = await startReply({
    client: c2, locationId: "LOC", saved: STARTER_NOW, store: store2, contactId: "c1", message: "who is this?",
    deps: { draft: async () => ({ ...DRAFT, intent: "other", reply: "It's Matt." }) },
  });
  await settle();
  assert.deepEqual((await store2.getReplyDraft(j2.draftId)).actions, [], "a Tier 1 agent is never demoted");
  assert.equal(t2.some(([m, t]) => m === "POST" && t.includes("tier-3")), false);
});

test("three texts in a row become one draft, and the same text twice is one message", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  let drafts = 0;
  const deps = { draft: async () => { drafts++; return { ...DRAFT, reply: "Thanks, looking at 12 Elm now." }; }, debounceMs: 60 };
  const a = await startReply({ client, locationId: "LOC", saved: STARTER_NOW, store, contactId: "c1", message: "hey", deps });
  const b = await startReply({ client, locationId: "LOC", saved: STARTER_NOW, store, contactId: "c1", message: "it's 12 elm", deps });
  const c = await startReply({ client, locationId: "LOC", saved: STARTER_NOW, store, contactId: "c1", message: "needs a full reno", deps });
  assert.equal(c.job.phase, "waiting");
  assert.equal(a.job.status, "superseded");
  assert.equal(a.job.supersededBy, b.job.id);
  assert.equal(b.job.status, "superseded");
  const dup = await startReply({ client, locationId: "LOC", saved: STARTER_NOW, store, contactId: "c1", message: "needs a full reno", deps });
  assert.match(dup.skipped, /duplicate of/);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(c.job.status, "done", c.job.error);
  assert.equal(drafts, 1, "one model call for three texts");
  assert.equal((await store.listReplyDrafts("LOC", { status: "draft" })).length, 1);
});

test("a contact has their own daily cap when one is set; by default there is none", async () => {
  _resetJobs();
  const rows = Array.from({ length: 12 }, (_, i) => ({ id: `d${i}`, jobId: `ra-${i}`, locationId: "LOC", contactId: "c1", createdAt: iso(60_000), status: "sent" }));
  const store = fakeStore(rows);
  assert.equal(await countTodayForContact({ store, locationId: "LOC", contactId: "c1" }), 12);
  const capped = { ...STARTER_NOW, conversationAi: { ...STARTER_NOW.conversationAi, dailyCapPerContact: 12 } };
  const r = await startReply({ client: deadClient, locationId: "LOC", saved: capped, store, contactId: "c1", message: "hi" });
  assert.match(r.skipped, /this contact's daily cap reached \(12\/12\)/);
  const other = await startReply({ client: deadClient, locationId: "LOC", saved: capped, store, contactId: "c2", message: "hi" });
  assert.ok(other.job, "another contact is unaffected");
  // Matt, 2026-09-22: Melissa W.'s eighth address filled the old default of 12 and six texts went unanswered.
  const free = await startReply({ client: deadClient, locationId: "LOC", saved: STARTER_NOW, store, contactId: "c1", message: "hi again" });
  assert.ok(free.job, "no per-contact cap by default");
});

test("when a person replied to them minutes ago, the bot drafts but never sends itself", async () => {
  const stamp = new Date(Date.now() - 5 * 60000).toISOString().slice(0, 16).replace("T", " ");
  const transcript = `[${stamp}] THEM sms: any update?\n[${stamp}] US sms: Yes, calling you in ten.`;
  assert.deepEqual(lastOutbound(transcript).text, "Yes, calling you in ten.");
  const store = fakeStore([{ id: "x", locationId: "LOC", contactId: "c1", status: "sent", sentText: "something else", createdAt: iso(1000) }]);
  const h = await humanHasThread({ store, locationId: "LOC", contactId: "c1", transcript, minutes: 30 });
  assert.ok(h && h.minutesAgo <= 6);
  const ours = fakeStore([{ id: "x", locationId: "LOC", contactId: "c1", status: "sent", sentText: "Yes, calling you in ten.", createdAt: iso(1000) }]);
  assert.equal(await humanHasThread({ store: ours, locationId: "LOC", contactId: "c1", transcript, minutes: 30 }), null, "our own auto-send doesn't count");
  const old = transcript.split(stamp).join(new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 16).replace("T", " "));
  assert.equal(await humanHasThread({ store, locationId: "LOC", contactId: "c1", transcript: old, minutes: 30 }), null);
  const cfg = conversationConfig(AUTO_SAVED);
  assert.match(decideAutoSend({ gate: { ok: true, flags: [] }, party: "agent", intent: "question", config: cfg, sendsEnabled: true, humanActive: h }).reason, /you replied to them \d+ minutes ago/);
});

// Kyle R., 2026-10-05: Matt called him and the bot texted him asking for the
// address three minutes in. A call reads "[…] US call" with
// no colon (or "US call TRANSCRIPT:"), so the hand-reply check never saw it.
test("when you called them minutes ago, the bot doesn't text over your call", async () => {
  const stamp = new Date(Date.now() - 3 * 60000).toISOString().slice(0, 16).replace("T", " ");
  const store = fakeStore([]);
  for (const transcript of [
    `[${stamp}] THEM sms: we are priced right\n[${stamp}] US call`,
    `[${stamp}] THEM sms: we are priced right\n[${stamp}] US call TRANSCRIPT:\nSpeaker 1: Hello.\nSpeaker 2: Hey, this is Matt.`,
  ]) {
    assert.equal(lastOutbound(transcript).channel, "call");
    const h = await humanHasThread({ store, locationId: "LOC", contactId: "c1", transcript, minutes: 30 });
    assert.ok(h && h.minutesAgo <= 4, "a call is a person on the thread");
    assert.equal(h.by, "call");
    const cfg = conversationConfig(AUTO_SAVED);
    assert.match(decideAutoSend({ gate: { ok: true, flags: [] }, party: "agent", intent: "question", config: cfg, sendsEnabled: true, humanActive: h }).reason, /you called them \d+ minutes? ago — you have the thread/);
  }
});

test("what the bot learns is filed to the same fields the sweep keeps, merged not overwritten", async () => {
  const calls = [];
  const client = {
    call: async (path, opts = {}) => {
      calls.push([opts.method || "GET", path, opts.body]);
      if (path.endsWith("/customFields") && !opts.method) {
        return { customFields: [
          { id: "f-pd", name: "Personal Details", fieldKey: "contact.personal_details" },
          { id: "f-area", name: "Areas Served", fieldKey: "contact.agent_market_area" },
          { id: "f-hist", name: "Deal History", fieldKey: "contact.agent_deal_history" },
          { id: "f-sum", name: "Last Conversation Summary", fieldKey: "contact.last_convo_summary" },
          { id: "f-date", name: "Last Conversation Date", fieldKey: "contact.last_convo_date" },
        ] };
      }
      return {};
    },
  };
  const r = await applyProfileUpdates({
    client, locationId: "LOC", contactId: "c1", party: "agent",
    profile: { personalDetails: "knee surgery last week, two kids", marketAreas: "Tacoma", dealHistoryLine: "7 Pine Ct | sent us the listing — vacant", nextAction: "", priceMin: 0, priceMax: 0, propertyTypes: "", rehabAppetite: "", exclusions: "" },
    custom: { personal_details: "Two kids, from Boise", agent_market_area: "Kent, Auburn", agent_deal_history: "2026-08-01 | 12 Elm St | we offered — 410k" },
    summary: "Agent sent 7 Pine and mentioned surgery.", config: conversationConfig(STARTER_NOW), now: Date.parse("2026-09-04T18:00:00Z"),
  });
  assert.deepEqual(r.written.sort(), ["agent_deal_history", "agent_market_area", "last_convo_date", "last_convo_summary", "personal_details"]);
  assert.equal(r.learned.length, 3);
  const put = calls.find(([m, p]) => m === "PUT" && p === "/contacts/c1");
  const byId = Object.fromEntries(put[2].customFields.map((f) => [f.id, f.value]));
  assert.equal(byId["f-pd"], "Two kids, from Boise, knee surgery last week", "the duplicate fact is dropped, the new one appended");
  assert.equal(byId["f-area"], "Kent, Auburn, Tacoma");
  assert.match(byId["f-hist"], /^2026-08-01 \| 12 Elm St.*\n2026-09-04 \| 7 Pine Ct \| sent us the listing — vacant$/);
  assert.equal(byId["f-date"], "2026-09-04");
  assert.equal(mergeFacts("a, b", "B, c"), "a, b, c");
  const nothing = await applyProfileUpdates({ client, locationId: "LOC", contactId: "c1", party: "agent", profile: null, config: conversationConfig(STARTER_NOW) });
  assert.deepEqual(nothing, { learned: [], written: [] });
});

test("a run files the profile and the note says what it learned", async () => {
  _resetJobs();
  const { client, notes } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: PRICING_ON, store, contactId: "c1", message: "back from surgery, still got 7 Pine if you want it",
    deps: { draft: async () => ({ ...DRAFT, intent: "deal_available", reply: "Hope the recovery's going well. Yes on 7 Pine, let me run it by underwriting today.", propertyAddress: "7 Pine Ct",
      profile: { personalDetails: "recovering from surgery", marketAreas: "", dealHistoryLine: "7 Pine Ct | sent us the listing", nextAction: "", priceMin: 0, priceMax: 0, propertyTypes: "", rehabAppetite: "", exclusions: "" } }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  // the stub answers customFields with an error → the write is a warning, the learned lines still show
  assert.ok(d.profileUpdates === undefined || d.profileUpdates.learned.length >= 1);
  assert.match(d.warnings.join(" · ") + (d.profileUpdates ? "" : " profile"), /profile/);
  assert.match(notes[0], /AI drafted a reply/);
});

test("counter and pass update the offer, passing updates the investor, through the wired deps", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  store.listOffers = async () => [{ id: "o1", ...OFFERS[0] }];   // a counter on a house we offered on
  const seen = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_NOW, store, contactId: "c1", message: "would you do 425k?",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "counter", needsHuman: true, humanReason: "named a number", counterAmount: 425000, reply: "Let me run 425k by my partner today." }),
      setOfferStatus: async (args) => { seen.push(args); return { ok: true, address: "12 Elm St", status: args.status }; },
    },
  });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.deepEqual(d.actions.map((a) => [a.type, a.status, a.detail]), [["mark_offer_countered", "done", "offer on 12 Elm St marked countered"]]);
  assert.equal(seen[0].status, "countered");
  assert.match(seen[0].note, /countered at \$425,000/);

  _resetJobs();
  const { client: ic } = ghlStubFor(["investor"]);
  const store2 = fakeStore();
  store2.listDeals = async () => [DEAL];
  const inv = [];
  const { job: j2 } = await startReply({
    client: ic, locationId: "LOC", saved: STARTER_NOW, store: store2, contactId: "c1", message: "gonna pass on 54th",
    deps: {
      draft: async () => ({ ...INVESTOR_DRAFT, intent: "passing", reply: "Understood, thanks for looking.", propertyAddress: "2010 NE 54th St" }),
      setInvestorStatus: async (args) => { inv.push(args); return { ok: true, address: "2010 NE 54th St", status: "passed" }; },
    },
  });
  await settle();
  const d2 = await store2.getReplyDraft(j2.draftId);
  assert.deepEqual(d2.actions.map((a) => [a.type, a.status]), [["mark_investor_passed", "done"]]);
  assert.equal(inv[0].status, "passed");
});

/* ---------- the realm check: numbers land, the bot floats them ---------- */

import { startProactive } from "./reply-agent.js";

const LANDED = {
  id: "o9", address: "12 Elm St, Renton, WA 98056", contactId: "c1", cashAmount: 410000, askingPrice: 525000,
  status: "new", createdAt: iso(1000), terms: { closingDays: 14, earnestMoney: 2500, condition: "as-is" },
};

// The agent has already given us their read. In production that is what
// afterAgentTake waits for before it fires the realm check — a price with
// nothing anchoring it reads as a lowball, so the take check goes first.
const withTheirTake = (store, contactId = "c1") => {
  store.events.set(`LOC|${contactId}`, [
    { type: "agent_estimate", at: iso(900), address: LANDED.address, data: { arv: 520000, rehab: 85000 } },
  ]);
  return store;
};

test("when an underwrite lands, the bot drafts a realm check that floats the number from the book", async () => {
  _resetJobs();
  const { client, notes, tags } = ghlStubFor(["agent"]);
  const store = withTheirTake(fakeStore());
  store.listOffers = async () => [LANDED];
  let seen;
  const { job } = await startProactive({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", kind: "realm_check", offer: LANDED, sendsEnabled: true,
    deps: { draft: async (args) => { seen = args; return { ...DRAFT, intent: "realm_check", reply: "Ran 12 Elm. We'd likely land around 410k cash, as-is, 14-day close. Is that in the realm for your seller before I send it over?", summary: "Floats 410k on 12 Elm." }; } },
  });
  assert.ok(job, "started");
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(job.outbound, "realm_check");
  assert.equal(seen.outbound.kind, "realm_check");
  assert.equal(seen.outbound.amountText, "$410,000");
  assert.match(seen.outbound.terms, /14-day close, as-is/);
  assert.match(seen.context.text, /our cash offer \$410,000 \(asking \$525,000\) terms: 14-day close, \$2,500 earnest money, as-is/);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.intent, "realm_check");
  assert.equal(d.outbound.address, "12 Elm St, Renton, WA 98056");
  assert.equal(d.autoSendable, true, d.flags.join(" · "));
  // The starter lets it go on its own, so this counts down instead of
  // waiting — the one message the bot STARTS rather than answers. The number
  // it floats came from the offer book and nowhere else; the money guard
  // above is what makes that safe, and the realmCheck switch turns just this
  // off without touching replies.
  assert.equal(d.status, "scheduled");
  assert.ok(d.sendAt, "counting down");
  assert.equal(d.autoSend.decided, true, d.autoSend.reason);
  assert.deepEqual(tags, [["POST", ["reply-draft"]]]);
  assert.match(notes[0], /AI drafted a realm check on 12 Elm St.*\(\$410,000\)/);
});

test("the realm check respects the playbook switch, the hands-off tag, and the allowlist", async () => {
  _resetJobs();
  const off = { ...STARTER_SAVED, conversationAi: { ...STARTER_SAVED.conversationAi, parties: { ...STARTER_SAVED.conversationAi.parties, agent: { ...STARTER_SAVED.conversationAi.parties.agent, realmCheck: { enabled: false } } } } };
  const r = await startProactive({ client: deadClient, locationId: "LOC", saved: off, store: withTheirTake(fakeStore()), contactId: "c1", offer: LANDED });
  assert.match(r.skipped, /realm check is off/);
  const noNumber = await startProactive({ client: deadClient, locationId: "LOC", saved: STARTER_SAVED, store: withTheirTake(fakeStore()), contactId: "c1", offer: { ...LANDED, cashAmount: null } });
  assert.match(noNumber.skipped, /no number to float/);

  // A price with nothing anchoring it never goes: with the take check on and
  // no read from them on record, the realm check stands aside for it.
  const noTake = await startProactive({ client: deadClient, locationId: "LOC", saved: STARTER_SAVED, store: fakeStore(), contactId: "c1", offer: LANDED });
  assert.match(noTake.skipped, /take check goes first/);

  const { client } = ghlStubFor(["agent", "stop bot"]);
  const { job } = await startProactive({ client, locationId: "LOC", saved: STARTER_SAVED, store: withTheirTake(fakeStore()), contactId: "c1", offer: LANDED, deps: { draft: async () => DRAFT } });
  await settle();
  assert.equal(job.status, "held");

  _resetJobs();
  const on = { ...STARTER_SAVED, conversationAi: { ...STARTER_SAVED.conversationAi, parties: { ...STARTER_SAVED.conversationAi.parties, agent: { ...STARTER_SAVED.conversationAi.parties.agent, autoSend: { enabled: true, intents: ["realm_check"] } } } } };
  const { client: c2 } = ghlStubFor(["agent"]);
  const store = withTheirTake(fakeStore());
  store.listOffers = async () => [LANDED];
  const { job: j2 } = await startProactive({
    client: c2, locationId: "LOC", saved: on, store, contactId: "c1", offer: LANDED, sendsEnabled: true,
    deps: { draft: async () => ({ ...DRAFT, intent: "realm_check", reply: "We'd land around 410k as-is. In the realm for the seller?" }), now: () => NOW, random: () => 0 },
  });
  await settle();
  const d = await store.getReplyDraft(j2.draftId);
  assert.equal(d.status, "scheduled", d.autoSend?.reason);
});

test("'in the realm' notes the offer and tags the agent; the math stays hidden unless the switch is on", async () => {
  _resetJobs();
  const { client, tags } = ghlStubFor(["agent"]);
  const store = fakeStore();
  store.listOffers = async () => [{ ...LANDED, arv: 620000, repairs: 55000 }];
  const realm = [];
  let seen;
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: "yeah that works, send it over",
    deps: {
      draft: async (args) => { seen = args; return { ...DRAFT, intent: "realm_yes", reply: "Great, sending it over today.", propertyAddress: "12 Elm St" }; },
      setOfferRealm: async (args) => { realm.push(args); return { ok: true, address: "12 Elm St, Renton, WA 98056", answer: "yes" }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(seen.context.text.includes("our math"), false, "ARV and repairs stay out of the prompt");
  assert.equal(seen.context.amounts.includes(620000), false);
  const d = await store.getReplyDraft(job.draftId);
  // The documents ride the same rule but ask: a person clicks Send.
  assert.deepEqual(d.actions.map((a) => [a.type, a.status]), [["add_tags", "done"], ["mark_offer_realm_yes", "done"], ["send_offer", "pending"]]);
  assert.equal(d.actions.find((a) => a.type === "send_offer").mode, "ask");
  assert.equal(realm[0].answer, "yes");
  assert.ok(tags.some(([m, t]) => m === "POST" && t.includes("realm-yes")));

  const shown = { ...STARTER_SAVED, conversationAi: { ...STARTER_SAVED.conversationAi, parties: { ...STARTER_SAVED.conversationAi.parties, agent: { ...STARTER_SAVED.conversationAi.parties.agent, showMath: true } } } };
  _resetJobs();
  let seen2;
  await startReply({ client, locationId: "LOC", saved: shown, store, contactId: "c1", message: "why so low?", deps: { draft: async (args) => { seen2 = args; return DRAFT; } } });
  await settle();
  // No calc on this row: the figures are there, the costs can't be, so the
  // method is described and not added up.
  assert.match(seen2.context.text, /\[our math: ARV \$620,000; rehab \$55,000; less closing, holding and our profit and risk = the offer — the figures don't tie/);
  assert.doesNotMatch(seen2.context.text, /assign|wholesale|\bfee\b/i, "what we make and how we exit is never in the math line");
  assert.ok(seen2.context.amounts.includes(620000) && seen2.context.amounts.includes(55000));

  // A priced offer: every cost, in Matt's framing, and profit and risk with no figure.
  const calc = calculateOffers({ address: "12 Elm St, Renton, WA 98056", arv: 500000, repairs: 50000 }, { underwriteMode: "mao", maoPctOfArv: 75, wholesaleFee: 30000 });
  store.listOffers = async () => [{ ...LANDED, cashAmount: calc.offers.cash.amount, calc }];
  _resetJobs();
  let seen3;
  await startReply({ client, locationId: "LOC", saved: shown, store, contactId: "c1", message: "how did you get to 295?", deps: { draft: async (args) => { seen3 = args; return DRAFT; } } });
  await settle();
  assert.match(seen3.context.text, /\[our math: we base it on about 69% of what it's worth fixed up, less the work — ARV \$500,000; closing to buy and resell about \$38,245 .*holding about \$25,538 for 5 months .*rehab \$50,000; what's left is our profit and risk \(never give it a figure\) = the offer\]/);
  assert.doesNotMatch(seen3.context.text, /91,217/, "profit and risk has no figure in the prompt");
  for (const n of [500000, 50000, 38245, 38000, 25538, 26000]) assert.ok(seen3.context.amounts.includes(n), String(n));
  assert.deepEqual(seen3.context.hiddenAmounts, [91217], "the gate holds a text that names profit and risk");
});

test("a text that puts a figure on our profit and risk is held", () => {
  const draft = { intent: "question", confidence: "high", needsHuman: false, propertyAddress: "12 Elm St" };
  const ok = evaluateReplyGates({ draft: { ...draft, reply: "We base it on about 69% of the 500 it's worth fixed up, less the 50 of work; the rest is about 38 to buy and resell, 26 to hold it 5 months, and our profit and risk, which lands us at 295." },
    party: "agent", allowedAmounts: [295000, 500000, 50000, 38000, 26000], hiddenAmounts: [91217], ourAmount: 295000 });
  assert.deepEqual(ok.flags, []);
  for (const reply of ["...and about 91 is our profit and risk, so 295.", "the other 91k is our margin for the risk", "Profit and risk comes to $91,217."]) {
    const held = evaluateReplyGates({ draft: { ...draft, reply }, party: "agent", allowedAmounts: [295000], hiddenAmounts: [91217], ourAmount: 295000 });
    assert.ok(held.flags.some((f) => /figure on our profit and risk/.test(f)), reply);
  }
});

test("a cap of 0 is no cap, on the location and on the contact", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  // A store that would trip any cap above zero: plenty of drafts already today.
  const store = fakeStore();
  const today = new Date().toISOString();
  for (let i = 0; i < 40; i++) {
    store.rows.set(`old${i}`, { id: `old${i}`, jobId: `j${i}`, locationId: "LOC", contactId: "c1", status: "sent", createdAt: today });
  }
  const uncapped = { ...STARTER_NOW, conversationAi: { ...STARTER_NOW.conversationAi, dailyCap: 0, dailyCapPerContact: 0 } };
  const { skipped, job } = await startReply({
    client, locationId: "LOC", saved: uncapped, store, contactId: "c1", message: "still interested?",
    deps: { draft: async () => DRAFT },
  });
  assert.equal(skipped, null, "no cap means no cap");
  assert.ok(job);

  // And a cap that is set still bites.
  _resetJobs();
  const capped = { ...STARTER_NOW, conversationAi: { ...STARTER_NOW.conversationAi, dailyCap: 5 } };
  const r = await startReply({
    client, locationId: "LOC", saved: capped, store, contactId: "c1", message: "still interested?",
    deps: { draft: async () => DRAFT },
  });
  assert.match(r.skipped, /daily cap reached \(40\/5\)/);
});

test("Subject Property follows the newest property the agent surfaces, on any intent", async () => {
  const filed = [];
  const client = { call: async (path, o = {}) => {
    if (o.method === "PUT" && /\/contacts\//.test(path)) { filed.push(o.body?.customFields); return {}; }
    return { customField: { id: "f1" }, customFields: [], contact: { id: "c1", tags: ["agent"] }, contacts: [] };
  } };
  const run = async ({ propertyAddress, intent = "question", custom = {} }) =>
    applyProfileUpdates({
      client, locationId: "LOC", contactId: "c1", party: "agent",
      profile: null, custom, subjectProperty: propertyAddress, config: { profile: {} },
    });

  // A question is not a tier-1 read, and it still moves the aim — an agent can
  // raise a new property anywhere in a thread.
  assert.ok((await run({ propertyAddress: "1130 NW 57th St, Seattle, WA 98107", intent: "question" }))
    .learned.includes("subject property: 1130 NW 57th St, Seattle, WA 98107"));

  // Already on that property: no write, so the contact's audit trail is not
  // churned with the same value. Spelling differences don't count as a move.
  assert.deepEqual((await run({
    propertyAddress: "1130 Northwest 57th Street, Seattle, WA 98107",
    custom: { subject_property: "1130 NW 57th St, Seattle, WA 98107" },
  })).written, [], "the same property written two ways is not a new property");

  // They turn to a different one: the aim follows.
  assert.ok((await run({
    propertyAddress: "22018 76th Ave W, Edmonds, WA 98026",
    custom: { subject_property: "1130 NW 57th St, Seattle, WA 98107" },
  })).learned.some((l) => l.startsWith("subject property: 22018")));

  // Prose is not an aim. The underwriter would search on this and find a
  // different house, so it must leave the field pointing where it was.
  for (const vague of ["the Tacoma one", "her listing", "that one we discussed", ""]) {
    assert.deepEqual((await run({
      propertyAddress: vague, custom: { subject_property: "1130 NW 57th St, Seattle, WA 98107" },
    })).written, [], `"${vague}" must not become the underwriter's aim`);
  }

  // An investor naming a property never touches it — it aims acquisitions.
  assert.deepEqual((await applyProfileUpdates({
    client, locationId: "LOC", contactId: "c1", party: "investor",
    profile: null, custom: {}, subjectProperty: "22018 76th Ave W, Edmonds, WA 98026", config: { profile: {} },
  })).written, []);
});


/* ---------- the record: what a draft leaves behind ---------- */

test("what a draft learns is filed to the record with the draft as its source, and GHL gets the identical write", async () => {
  const payloads = [];
  const client = { call: async (p, o = {}) => {
    if (o.method === "PUT") payloads.push(JSON.stringify(o.body));
    return { customFields: [], customField: { id: "f1" } };
  } };
  const profile = { personalDetails: "two kids, hip surgery in August", marketAreas: "Tacoma, Gig Harbor", priceMax: 600000, propertyTypes: "sfr", rehabAppetite: "heavy", exclusions: "no condos",
    dealHistoryLine: "22018 76th Ave W, Edmonds, WA | passed — too far", nextAction: "send her the Tacoma one" };
  const args = { client, locationId: "LOC", contactId: "c1", party: "investor", profile, custom: {}, summary: "Passed on Edmonds, wants Tacoma.",
    config: { profile: { writeSummary: true } }, now: Date.parse("2026-09-07T18:00:00Z") };
  const without = await applyProfileUpdates({ ...args });
  const store = fakeStore();
  const withStore = await applyProfileUpdates({ ...args, store, draftId: "d42", intent: "passing", inbound: "no thanks" });
  assert.deepEqual(withStore.learned, without.learned);
  assert.equal(payloads[1], payloads[0], "the GHL write is byte-identical with or without the record");

  const p = await store.getContactProfile("LOC", "c1");
  const facts = Object.fromEntries(Object.entries(p.facts).map(([k, v]) => [k, v.map((e) => e.value)]));
  assert.deepEqual(facts.personal_details, ["two kids", "hip surgery in August"]);
  assert.deepEqual(facts.buybox_areas, ["Tacoma", "Gig Harbor"]);
  assert.deepEqual(facts.buybox_price_max, ["600000"]);
  assert.deepEqual(facts.rehab_appetite, ["heavy"]);
  assert.deepEqual(facts.buybox_exclusions, ["no condos"]);
  assert.deepEqual(facts.last_convo_summary, ["Passed on Edmonds, wants Tacoma."]);
  assert.ok(Object.values(p.facts).flat().every((e) => e.source === "conversation" && e.ref === "d42"), "every fact names the draft");
  const events = await store.listContactEvents("LOC", "c1");
  const types = events.map((e) => e.type).sort();
  assert.ok(types.includes("text_summary") && types.includes("investor_passed"), types.join(","));
  const passed = events.find((e) => e.type === "investor_passed");
  assert.equal(passed.data.note, "too far");
  assert.equal(passed.at.slice(0, 10), "2026-09-07", "an undated learned line takes the draft's day");
  assert.equal(events.find((e) => e.type === "text_summary").data.intent, "passing");
  assert.ok(events.filter((e) => e.type === "fact_learned").length >= 6);
});

test("an agent's new property lands in the record as the subject and as an event", async () => {
  const client = { call: async () => ({ customFields: [], customField: { id: "f1" } }) };
  const store = fakeStore();
  await applyProfileUpdates({ client, locationId: "LOC", contactId: "a1", party: "agent", profile: null, custom: { subject_property: "1 Old St, Kent, WA" },
    subjectProperty: "9 New Ave, Renton, WA 98056", config: { profile: {} }, store, draftId: "d7" });
  const p = await store.getContactProfile("LOC", "a1");
  assert.equal(p.facts.subject_property.at(-1).value, "9 New Ave, Renton, WA 98056");
  const ev = (await store.listContactEvents("LOC", "a1", { types: ["subject_property_set"] }))[0];
  assert.equal(ev.address, "9 New Ave, Renton, WA 98056");
  assert.equal(ev.data.from, "1 Old St, Kent, WA");
  assert.equal(ev.ref, "d7");
});

test("a real run leaves the conversation on the timeline", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["investor"]);
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_NOW, store, contactId: "c1", message: "interested, send me the package",
    deps: { draft: async () => ({ ...DRAFT, intent: "interested", summary: "Wants the package.", profile: { personalDetails: "", marketAreas: "Everett", dealHistoryLine: "", nextAction: "", priceMin: 0, priceMax: 0, propertyTypes: "", rehabAppetite: "", exclusions: "" } }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const events = await store.listContactEvents("LOC", "c1");
  const summary = events.find((e) => e.type === "text_summary");
  assert.ok(summary, "the conversation is an event");
  assert.equal(summary.ref, job.draftId, "keyed to the draft that was written");
  assert.ok(events.some((e) => e.type === "tag_added" && e.data.tag === "investor-active"), "the tier tag the rule applied is on the timeline");
  assert.deepEqual((await store.getContactProfile("LOC", "c1")).facts.buybox_areas.map((e) => e.value), ["Everett"]);
});

// What went wrong (2026-11-09 audit): how a buyer pays was unknown in 283 of
// 307 buyer threads though many had said it, and a buyer who took a contract
// was still lining up money three days later. What they say is filed.
test("a buyer who says they use hard money has it on their record", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["investor"]);
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_NOW, store, contactId: "c1", message: "Could work. We use hard money on these, close in about 3 weeks",
    deps: { draft: async () => ({ ...DRAFT, intent: "interested", summary: "Might want it.", reply: "Sounds good, I'll send the details." }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const funding = (await store.getContactProfile("LOC", "c1")).facts.buyer_funding;
  assert.deepEqual(funding.map((e) => [e.value, e.source, e.ref]), [["hard_money", "conversation", job.id]]);

  // A question about money isn't how they pay, and an agent's words are never a buyer's funding.
  _resetJobs();
  const asks = fakeStore();
  const r2 = await startReply({
    client, locationId: "LOC", saved: STARTER_NOW, store: asks, contactId: "c1", message: "Would the seller take hard money?",
    deps: { draft: async () => ({ ...DRAFT, intent: "question", summary: "Asked about terms." }) },
  });
  await settle();
  assert.equal(r2.job.status, "done", r2.job.error);
  assert.equal((await asks.getContactProfile("LOC", "c1"))?.facts?.buyer_funding, undefined);
  _resetJobs();
  const agentStore = fakeStore();
  const r3 = await startReply({
    client: ghlStubFor(["agent"]).client, locationId: "LOC", saved: STARTER_NOW, store: agentStore, contactId: "c1", message: "Seller wants all cash, no financing",
    deps: { draft: async () => ({ ...DRAFT, intent: "question", summary: "Cash only." }) },
  });
  await settle();
  assert.equal(r3.job.status, "done", r3.job.error);
  assert.equal((await agentStore.getContactProfile("LOC", "c1"))?.facts?.buyer_funding, undefined);
});

test("an agent's own ARV and rehab are kept as theirs, recorded on the property, and never become ours", async () => {
  const { normalizeAgentTake } = await import("./reply-agent.js");
  assert.deepEqual(normalizeAgentTake({ agentArv: 715000, agentRehab: 40000, agentTakeNote: "comps support 715, cosmetic" }), { arv: 715000, rehab: 40000, note: "comps support 715, cosmetic" });
  assert.equal(normalizeAgentTake({ agentArv: 0, agentRehab: 0, agentTakeNote: "" }), null, "nothing stated is nothing");
  assert.deepEqual(normalizeAgentTake({ agentArv: "715000.6", agentRehab: -5 }), { arv: 715001, rehab: 0, note: "" });

  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: PRICING_ON, store, contactId: "c1",
    message: "12703 Vernon Ave SW — I'd say 715 done, maybe 40k of work, mostly cosmetic",
    deps: { draft: async () => ({ ...DRAFT, intent: "new_property", propertyAddress: "12703 Vernon Ave SW, Lakewood, WA",
      reply: "715 done and about 40k of work. Running it by underwriting today.", agentArv: 715000, agentRehab: 40000, agentTakeNote: "715 done, ~40k mostly cosmetic" }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.deepEqual(d.agentTake, { arv: 715000, rehab: 40000, note: "715 done, ~40k mostly cosmetic" });
  // Echoing THEIR numbers back must not read as inventing one: a new
  // property with their own take on it is exactly the reply that should be
  // free to send itself.
  assert.ok(!d.flags.some((f) => /not in the offer book|contract price/.test(f)), `their own numbers echoed back are not invented: ${d.flags.join(" · ")}`);
  assert.equal(d.autoSendable, true, d.flags.join(" · "));
  const ev = (await store.listContactEvents("LOC", "c1", { types: ["agent_estimate"] }))[0];
  assert.ok(ev, "recorded on the property");
  assert.equal(ev.address, "12703 Vernon Ave SW, Lakewood, WA");
  assert.deepEqual([ev.data.arv, ev.data.rehab], [715000, 40000]);
  assert.equal(ev.ref, job.draftId);
});

/* ---------- our number goes; their read is never waited for ---------- */

// Until 2026-10-21 the number waited for their read: a take check floated our
// ARV and rehab and asked "what do you think?". Matt: agents push back,
// "you're the flipper, do the analysis yourself", and he prices every house.
test("a priced house floats our number without first asking the agent for their read", async () => {
  const { chooseProactiveKind } = await import("./reply-agent.js");
  const A = "12 Elm St, Renton, WA 98056";
  assert.equal(chooseProactiveKind({ events: [], address: A }), "realm_check", "nothing from them yet: the number still goes");
  assert.equal(chooseProactiveKind({ events: [{ type: "agent_estimate", at: iso(1), address: "12 Elm Street, Renton, WA 98056", data: { arv: 500000 } }], address: A }), "realm_check");
});

test("when numbers land with no take from them, the bot floats our ARV and rehab — and may not say the price", async () => {
  _resetJobs();
  const { client, notes } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const landed = { ...LANDED, arv: 850000, repairs: 200000 };
  store.listOffers = async () => [landed];
  let seen;
  const { job, skipped } = await startProactive({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", kind: "take_check", offer: landed, sendsEnabled: true,
    deps: { draft: async (args) => { seen = args; return { ...DRAFT, intent: "take_check", reply: "Just did a quick underwrite on 12 Elm. I'm seeing it around 850K fixed up with 200K+ of work. What's the seller hoping to get?", summary: "Floats our read on 12 Elm." }; } },
  });
  assert.equal(skipped, null, skipped);
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(seen.outbound.kind, "take_check");
  assert.equal(seen.outbound.arvK, "850K", "no dollar sign: the read goes out as a text");
  assert.equal(seen.outbound.rehabK, "200K");
  assert.match(seen.context.text, /OUR OFFERS TO THIS AGENT/);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.intent, "take_check");
  assert.deepEqual(d.outbound, { kind: "take_check", offerId: "o9", address: LANDED.address, arv: 850000, rehab: 200000 });
  assert.equal(d.autoSendable, true, d.flags.join(" · "));
  assert.equal(d.status, "scheduled", "take_check is on the starter allowlist");
  assert.match(notes[0], /AI drafted/);

  // The same draft naming the cash number is held: that is the number we are
  // deliberately not saying yet, so for a take check it is forbidden outright.
  _resetJobs();
  const store2 = fakeStore();
  store2.listOffers = async () => [landed];
  const leaky = await startProactive({
    client, locationId: "LOC", saved: STARTER_SAVED, store: store2, contactId: "c1", kind: "take_check", offer: landed, sendsEnabled: true,
    deps: { draft: async () => ({ ...DRAFT, intent: "take_check", reply: "Thinking 850K ARV, 200K rehab, so we'd be around 410,000. Thoughts?", summary: "leaks" }) },
  });
  await settle();
  assert.equal(leaky.job.status, "done", leaky.job.error);
  const ld = await store2.getReplyDraft(leaky.job.draftId);
  assert.equal(ld.autoSendable, false);
  assert.ok(ld.flags.some((f) => /410,000/.test(f)), `the price is the one number a take check may not say: ${ld.flags.join(" · ")}`);
  // A float is marked as gone when it's queued, so it is never dropped: it
  // waits for a person (review, 2026-10-04).
  assert.equal(ld.status, "draft", "waits for a person");
});

test("a take check needs numbers to float, and its switch", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const bare = await startProactive({ client, locationId: "LOC", saved: STARTER_SAVED, store: fakeStore(), contactId: "c1", kind: "take_check", offer: LANDED, sendsEnabled: true, deps: { draft: async () => DRAFT } });
  assert.match(bare.skipped, /no ARV or rehab to float/);
  const off = { ...STARTER_SAVED, conversationAi: { ...STARTER_SAVED.conversationAi, parties: { ...STARTER_SAVED.conversationAi.parties, agent: { ...STARTER_SAVED.conversationAi.parties.agent, takeCheck: { enabled: false } } } } };
  const r = await startProactive({ client, locationId: "LOC", saved: off, store: fakeStore(), contactId: "c1", kind: "take_check", offer: { ...LANDED, arv: 1, repairs: 1 }, sendsEnabled: true, deps: { draft: async () => DRAFT } });
  assert.match(r.skipped, /take check is off/);
});

/* ---------- price once (2026-10-15): the seller's number first, a range on a big house ---------- */

const withAgent = (saved, agent) => ({ ...saved, conversationAi: { ...saved.conversationAi, parties: { ...saved.conversationAi.parties,
  agent: { ...saved.conversationAi.parties.agent, ...agent } } } });
const LISTED_FIRST = withAgent(STARTER_SAVED, { listedFirst: { enabled: true, minPctOfTheirs: 75 } });

test("a listed house's first text asks what the seller is hoping to get, and names no number of ours", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const landed = { ...LANDED, arv: 620000, repairs: 90000 };
  store.listOffers = async () => [landed];
  let seen;
  const r = await startProactive({
    client, locationId: "LOC", saved: LISTED_FIRST, store, contactId: "c1", kind: "realm_check", offer: landed, sendsEnabled: true,
    deps: { draft: async (args) => { seen = args; return { ...DRAFT, intent: "take_check", reply: "Quick underwrite on 12 Elm: I'm seeing it around 620K fixed up with 90K+ of work. What's the seller hoping to get?", summary: "Asks the seller's number." }; } },
  });
  assert.equal(r.skipped, null, r.skipped);
  assert.equal(r.job.outbound, "take_check", "our read goes, not our number");
  await settle();
  assert.equal(r.job.status, "done", r.job.error);
  assert.equal(seen.outbound.askSeller, true);
  assert.equal(seen.outbound.sellerQuestion, "what's the seller hoping to get?");
  const d = await store.getReplyDraft(r.job.draftId);
  assert.equal(d.outbound.kind, "take_check");
  assert.ok(!/410/.test(d.reply), "never our price");

  // Switched off, nothing changes: the take check still goes first.
  _resetJobs();
  const off = await startProactive({ client, locationId: "LOC", saved: STARTER_SAVED, store: fakeStore(), contactId: "c1", kind: "realm_check", offer: landed, sendsEnabled: true });
  assert.match(off.skipped, /take check goes first/);
});

test("a listed house far under the seller's number gets no number at all, and is left for Matt to price", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  store.events.set("LOC|c1", [{ type: "property_details", at: iso(900), address: LANDED.address, data: { sellerAsk: 600000 } }]);
  let drafted = false;
  const landed = { ...LANDED, arv: 620000, repairs: 90000 };
  const r = await startProactive({
    client, locationId: "LOC", saved: LISTED_FIRST, store, contactId: "c1", kind: "take_check", offer: landed, sendsEnabled: true,
    deps: { draft: async () => { drafted = true; return DRAFT; } },
  });
  assert.equal(r.job, null);
  assert.equal(r.noFit?.move, "no_fit");
  assert.equal(r.noFit.theirs, 600000);
  assert.match(r.skipped, /ours is 68% of the seller's 600K — too far apart to text a number/);
  assert.equal(drafted, false);

  // Their number is close enough: the float goes as it always did.
  _resetJobs();
  const near = fakeStore();
  near.events.set("LOC|c1", [{ type: "property_details", at: iso(900), address: LANDED.address, data: { sellerAsk: 500000 } }]);
  const ok = await startProactive({ client, locationId: "LOC", saved: LISTED_FIRST, store: near, contactId: "c1", kind: "take_check", offer: landed, sendsEnabled: true,
    deps: { draft: async () => ({ ...DRAFT, intent: "take_check", reply: "Thinking 620K ARV and 90K of work. What do you think?" }) } });
  assert.equal(ok.noFit, undefined);
  assert.ok(ok.job, ok.skipped);
  await settle();

  // A person pressing Float has decided.
  _resetJobs();
  const pressed = await startProactive({ client, locationId: "LOC", saved: LISTED_FIRST, store, contactId: "c1", kind: "take_check", offer: landed, sendsEnabled: true, personAsked: true,
    deps: { draft: async () => ({ ...DRAFT, intent: "take_check", reply: "Thinking 620K ARV and 90K of work. What do you think?" }) } });
  assert.equal(pressed.noFit, undefined);
  assert.ok(pressed.job);
  await settle();
});

test("a big house floats a range and asks for eyes on it, never their read, before it's a number we'd stand behind", async () => {
  const { conversationConfig, leadsWithNumber, floatStance } = await import("./reply-agent.js");
  const BIG = { ...LANDED, cashAmount: 610000, autoUnderwrite: { passed: true, compsUsedCount: 6, photosAnalyzed: 3 } };
  const rc = { ...STARTER_SAVED.conversationAi.parties.agent.realmCheck, enabled: true, leadWhenConfident: true, range: { enabled: false, pct: 5 } };
  const saved = withAgent(STARTER_SAVED, { realmCheck: { ...rc, highStakes: { enabled: true, overAmount: 500000 } } });
  const config = conversationConfig(saved);
  const stance = floatStance({ offer: BIG, config });
  assert.equal(stance.mode, "range");
  assert.equal(leadsWithNumber({ offer: BIG, config }), true, "a confident run leads with its number without the stance");
  assert.equal(leadsWithNumber({ offer: BIG, config, stance }), false, "not on a big house in range mode");
  const d = outboundDescriptor({ kind: "realm_check", offer: BIG, saved, dossier: null });
  assert.equal(d.confident, false, "the rough wording");
  assert.ok(d.range && d.range.high <= 610000 && d.range.low < d.range.high, "a range topped by our number");
  assert.equal(d.question?.key, "eyes");
  assert.ok(!d.math);
  const read = { have: { arv: { value: 800000 }, rehab: { value: 90000 } } };
  assert.equal(outboundDescriptor({ kind: "realm_check", offer: BIG, saved, dossier: read }).question?.key, "eyes", "a read they volunteered: still photos or a video");
  const seenNoRead = outboundDescriptor({ kind: "realm_check", offer: { ...BIG, seen: { at: iso(10), by: "you" } }, saved, dossier: null });
  assert.equal(seenNoRead.question?.key, "seller_number", "eyes are in: what the seller is hoping to get, never their read");
  const seen = outboundDescriptor({ kind: "realm_check", offer: { ...BIG, seen: { at: iso(10), by: "you" } }, saved, dossier: read });
  assert.equal(seen.stance, undefined, "their read and someone's been: firm");
  assert.equal(seen.range, undefined);
  const off = outboundDescriptor({ kind: "realm_check", offer: BIG, saved: withAgent(STARTER_SAVED, { realmCheck: rc }), dossier: null });
  assert.equal(off.confident, true, "switch off: as before");
  assert.equal(off.range, undefined);
});

test("their take arriving hands off to the realm check, and a confirmed address starts the underwrite", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const calls = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_NOW, store, contactId: "c1", message: "12 Elm — I'd say 800 done, maybe 150 of work",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "new_property", propertyAddress: "12 Elm St, Renton, WA 98056", reply: "Got it, thanks. Running it now.", agentArv: 800000, agentRehab: 150000, agentTakeNote: "800 done, 150 of work" }),
      afterAgentTake: async (args) => { calls.push(["afterAgentTake", args]); return { started: true }; },
      startUnderwrite: async (args) => { calls.push(["startUnderwrite", args.address]); return { job: { id: "uw1", dryRun: true } }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  // The reply that carried their read is handed along: the realm check it
  // starts may take that draft's place, and no other waiting row's.
  assert.deepEqual(calls.find((c) => c[0] === "afterAgentTake")[1], { contactId: "c1", address: "12 Elm St, Renton, WA 98056", draftId: job.draftId });
  assert.ok(calls.some((c) => c[0] === "startUnderwrite" && c[1] === "12 Elm St, Renton, WA 98056"), `the new_property rule kicks the underwrite off: ${JSON.stringify(calls)}`);
  const d = await store.getReplyDraft(job.draftId);
  assert.ok(d.actions.some((a) => a.type === "start_underwrite" && a.status === "done"), JSON.stringify(d.actions.map((a) => [a.type, a.status, a.detail || a.error])));
});

// Kyle R., 2026-10-05: a flip coming, no address. The underwrite fell back to
// his Subject Property — a house he'd called turnkey — and a number on that
// house went out.
test("a new house with no address yet isn't underwritten as the old house on file", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const uw = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_NOW, store, contactId: "c1", message: "Got a fix and flip coming up in Kent if you're interested",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "new_property", propertyAddress: "", reply: "Interested, yes. What's the address?" }),
      startUnderwrite: async (args) => { uw.push(args); return { job: { id: "uw1", dryRun: true } }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(uw.length, 0, "nothing to underwrite until the address comes");
  const d = await store.getReplyDraft(job.draftId);
  assert.equal((d.actions || []).filter((a) => a.type === "start_underwrite" && a.status !== "skipped").length, 0, JSON.stringify(d.actions.map((a) => [a.type, a.status])));
});

test("the two holds that kept biting are settings now, liberal by default", async () => {
  const { evaluateReplyGates: gates, conversationConfig } = await import("./reply-agent.js");
  const base = { intent: "question", confidence: "medium", needsHuman: true, humanReason: "a person has to send the package", reply: "Sending it over today.", propertyAddress: "", counterAmount: 0 };
  // Strict, as it was: both hold.
  const strict = gates({ draft: base, party: "investor", minConfidence: "high", holdOnNeedsHuman: true });
  assert.equal(strict.ok, false);
  assert.match(strict.flags.join(" · "), /medium confidence/);
  assert.match(strict.flags.join(" · "), /send the package/);
  // Liberal: neither holds; the money guard and the never-auto list still do.
  const liberal = gates({ draft: base, party: "investor", minConfidence: "medium", holdOnNeedsHuman: false });
  assert.equal(liberal.ok, true, liberal.flags.join(" · "));
  assert.equal(gates({ draft: { ...base, confidence: "low" }, party: "investor", minConfidence: "medium", holdOnNeedsHuman: false }).ok, false, "low is never sure enough");
  assert.equal(gates({ draft: { ...base, intent: "wants_to_buy", confidence: "high" }, party: "investor", minConfidence: "medium", holdOnNeedsHuman: false }).ok, false, "a commitment still waits");
  assert.equal(gates({ draft: { ...base, reply: "It's yours for $1,000,000." }, party: "investor", minConfidence: "medium", holdOnNeedsHuman: false }).ok, false, "an invented number still holds");
  // The starter and a saved config with the keys absent both come out liberal.
  const cfg = conversationConfig({ conversationAi: { version: 2 } });
  assert.equal(cfg.autoSend.minConfidence, "medium");
  assert.equal(cfg.autoSend.holdOnNeedsHuman, false);
});

test("an auto-send stands aside when you already answered, and picks up on the next inbound", async () => {
  const { sendReplyDraft } = await import("./reply-agent.js");
  const sent = [];
  const client = { call: async (p, o = {}) => { if (p === "/conversations/messages") sent.push(o.body); return {}; } };
  const now = Date.now();
  const stamp = (msAgo) => new Date(now - msAgo).toISOString().slice(0, 16).replace("T", " ");
  const scheduled = { id: "s1", locationId: "LOC", contactId: "c1", status: "scheduled", channel: "sms", reply: "Got it, I'll watch them today.",
    createdAt: new Date(now - 3 * 60000).toISOString(), sendAt: new Date(now).toISOString(), flags: [] };

  // You jumped in a minute after the draft was written: it stands aside.
  const store = fakeStore([scheduled]);
  const r = await sendReplyDraft({ client, store, locationId: "LOC", draftId: "s1", live: true, auto: true, now,
    readThread: async () => `[${stamp(4 * 60000)}] THEM sms: Sent\n[${stamp(60000)}] US sms: Perfect, watching now — is the ADU framed?` });
  assert.equal(r.skipped, "answered by you");
  assert.equal(sent.length, 0, "nothing went out");
  const d = await store.getReplyDraft("s1");
  assert.equal(d.status, "dismissed");
  assert.equal(d.answeredBy, "you");
  assert.match(d.flags.join(" · "), /you answered it yourself/);

  // Your reply came BEFORE the draft: the draft is the answer, it sends.
  const store2 = fakeStore([{ ...scheduled, createdAt: new Date(now - 30000).toISOString() }]);
  const r2 = await sendReplyDraft({ client, store: store2, locationId: "LOC", draftId: "s1", live: true, auto: true, now,
    readThread: async () => `[${stamp(4 * 60000)}] US sms: earlier reply\n[${stamp(2 * 60000)}] THEM sms: Sent` });
  assert.equal(r2.skipped, undefined);
  assert.equal(sent.length, 1);

  // The bot's own earlier send is not "you": it goes.
  const store3 = fakeStore([{ ...scheduled }, { id: "old", locationId: "LOC", contactId: "c1", status: "sent", sentText: "Got it, thanks.", createdAt: new Date(now - 2 * 60000).toISOString() }]);
  const r3 = await sendReplyDraft({ client, store: store3, locationId: "LOC", draftId: "s1", live: true, auto: true, now,
    readThread: async () => `[${stamp(60000)}] US sms: Got it, thanks.` });
  assert.equal(r3.skipped, undefined);
  assert.equal(sent.length, 2);

  // A person pressing Send is a person deciding: no second-guessing.
  const store4 = fakeStore([{ ...scheduled, status: "draft" }]);
  const r4 = await sendReplyDraft({ client, store: store4, locationId: "LOC", draftId: "s1", live: true, auto: false, now,
    readThread: async () => { throw new Error("must not be read on a manual send"); } });
  assert.equal(r4.ok, true);
  assert.equal(sent.length, 3);
});

test("a new Subject Property fires the tier-1 rule and the underwrite, whatever intent the burst read as", async () => {
  _resetJobs();
  const { client, tags } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const calls = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: PRICING_ON, store, contactId: "c1", sendsEnabled: true,
    message: "Ok sounds good. Here is the Auburn home. Address is 311 R st NE Auburn. Seller is a flipper, needs finishes, ADU not started.",
    deps: {
      // A burst like this often reads as a check-in, at medium confidence.
      draft: async () => ({ ...DRAFT, intent: "status_check", confidence: "medium", propertyAddress: "311 R St NE, Auburn, WA", reply: "Running 311 R St by underwriting today." }),
      startUnderwrite: async (args) => { calls.push(args.address); return { job: { id: "uw1", dryRun: true } }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  const via = d.actions.filter((a) => a.via === "subject moved");
  assert.ok(via.length, "the new-property rule ran because the subject moved");
  assert.ok(tags.some(([m, t]) => m === "POST" && t.includes("tier-1")), "tier-1 tag applied");
  assert.deepEqual(calls, ["311 R St NE, Auburn, WA"], "the underwrite started on the new address");
  assert.ok(d.actions.some((a) => a.type === "start_underwrite" && a.status === "done"));
  assert.equal(d.status, "scheduled", "the medium-confidence check-in reply still sends itself");
  // (An unchanged subject never counts as a move — that is the addressKey
  // comparison in applyProfileUpdates, tested with the Subject Property rule.)
});

/* ---------- the counter band: the one door through NEVER_AUTO ---------- */

import { releaseUnderGuard } from "./reply-agent.js";
import { GUARDED_AUTO, ASK_ONLY_ACTIONS, autoEligible, NEVER_AUTO, normalizeConversationAi } from "./shared/conversation-ai.js";
import { planActions } from "./conversation-actions.js";

const bandOn = (over = {}) => normalizeConversationAi({
  enabled: true,
  autoSend: { channels: ["sms"] },
  parties: { agent: { autoSend: { enabled: true, intents: ["question"] }, counterBand: { enabled: true, dailyCap: 2, ...over } } },
});
const passing = { kind: "counter_band", passed: true, theirAmount: 280000, ceiling: 285000, checks: [] };
const failing = { kind: "counter_band", passed: false, reason: "$320,000 is over the $285,000 ceiling", checks: [] };

test("a counter inside the band is released when the band is on", () => {
  const base = { send: false, code: "never_auto", reason: "a counter is a person's call" };
  const out = releaseUnderGuard({ base, party: "agent", intent: "counter", config: bandOn(), guard: passing });
  assert.equal(out.send, true);
  assert.match(out.reason, /released under the counter band/);
  assert.equal(out.exception.passed, true);
});

test("a counter inside the band still parks when the band is off", () => {
  const base = { send: false, code: "never_auto", reason: "a counter is a person's call" };
  const out = releaseUnderGuard({ base, party: "agent", intent: "counter", config: normalizeConversationAi({ enabled: true }), guard: passing });
  assert.equal(out.send, false);
  assert.equal(out.exception, null);
});

test("the band can only ever overturn one objection", () => {
  // THE test. A draft held for any reason other than "this intent is a
  // person's call" is never released, however well the arithmetic checks out.
  for (const code of ["gates", "bot_off", "human_active", "sends_off", "party_off", "not_allowlisted", "channel"]) {
    const out = releaseUnderGuard({ base: { send: false, code, reason: code }, party: "agent", intent: "counter", config: bandOn(), guard: passing });
    assert.equal(out.send, false, `${code} must not be releasable`);
    assert.equal(out.exception, null);
  }
});

test("a failed guard keeps the draft parked and says how far off it was", () => {
  const base = { send: false, code: "never_auto", reason: "a counter is a person's call" };
  const out = releaseUnderGuard({ base, party: "agent", intent: "counter", config: bandOn(), guard: failing });
  assert.equal(out.send, false);
  assert.match(out.reason, /over the \$285,000 ceiling/);
  assert.equal(out.exception.passed, false, "the verdict is kept even on a failure — that row is the tuning signal");
});

test("an intent outside the guarded set is never released", () => {
  const base = { send: false, code: "never_auto", reason: "a wants call is a person's call" };
  for (const intent of ["wants_call", "scheduling", "proof_of_funds", "opt_out"]) {
    assert.equal(releaseUnderGuard({ base, party: "agent", intent, config: bandOn(), guard: passing }).send, false, intent);
  }
});

test("an investor's price pushback is released only by the investor band: its own switch, its own guard, nothing borrowed from the agent's", () => {
  // Matt, 2026-09-17: a guarded investor band. It is the only addition to the guarded set.
  assert.deepEqual(GUARDED_AUTO.investor, ["wants_call", "wants_walkthrough", "price_pushback"]);
  assert.ok(NEVER_AUTO.investor.includes("price_pushback"), "still a person's call everywhere the band doesn't reach");
  assert.equal(autoEligible("investor").includes("price_pushback"), false, "and never a box on the auto-send grid");
  const base = { send: false, code: "never_auto", reason: "price pushback is a person's call" };
  const investorPass = { kind: "investor_band", passed: true, theirAmount: 415000, floor: 410000, releaseAmount: 415000, checks: [] };
  const investorOn = normalizeConversationAi({ enabled: true, parties: { investor: { priceBand: { enabled: true } } } });
  // The agent's band switched on releases nothing for an investor, whatever guard arrives.
  assert.equal(releaseUnderGuard({ base, party: "investor", intent: "price_pushback", config: bandOn(), guard: passing }).send, false);
  assert.equal(releaseUnderGuard({ base, party: "investor", intent: "price_pushback", config: bandOn(), guard: investorPass }).send, false, "the investor band's own switch is off");
  // The investor band on, but the guard is the agent's counter band: the wrong guard.
  assert.equal(releaseUnderGuard({ base, party: "investor", intent: "price_pushback", config: investorOn, guard: passing }).send, false);
  // Its own switch and its own guard: released, and it says so.
  const r = releaseUnderGuard({ base, party: "investor", intent: "price_pushback", config: investorOn, guard: investorPass });
  assert.equal(r.send, true);
  assert.match(r.reason, /released under the investor band/);
  // A failed investor band says why and stays held.
  const held = releaseUnderGuard({ base, party: "investor", intent: "price_pushback", config: investorOn, guard: { kind: "investor_band", passed: false, reason: "405000 against a floor of 410000", checks: [] } });
  assert.equal(held.send, false);
  assert.equal(held.code, "guard_failed");
  // Blocked by anything other than NEVER_AUTO (a gate, a person on the thread): never released.
  assert.equal(releaseUnderGuard({ base: { send: false, code: "gates", reason: "needs a person: names 400000" }, party: "investor", intent: "price_pushback", config: investorOn, guard: investorPass }).send, false);
  // a passing BAND guard on a scheduling intent is still the wrong guard
  assert.equal(releaseUnderGuard({ base, party: "investor", intent: "wants_call", config: investorOn, guard: investorPass }).send, false);
  // And an agent is never released by the investor's guard.
  assert.equal(releaseUnderGuard({ base: { send: false, code: "never_auto", reason: "a counter is a person's call" }, party: "agent", intent: "counter", config: bandOn(), guard: investorPass }).send, false);
});

/* ---------- the calendar as a guard ---------- */

const bookingOn = () => normalizeConversationAi({ enabled: true, booking: { enabled: true, calendarId: "cal1", calendarName: "Matt" } });
const bookingPass = { kind: "booking", passed: true, reason: "offers Fri Sep 11 at 10:00am", offered: [{ iso: "2026-09-11T17:00:00Z", label: "Fri Sep 11 at 10:00am" }], chosen: null };
const bookingFail = { kind: "booking", passed: false, reason: "no time was offered — a person should answer this one", offered: [], chosen: null };

// Matt, 2026-11-10: "I think the bot actually booking calls has not been
// helpful. It's up to me to really call the agent so let's not have those
// scheduled calls." Prod may have the calendar saved on. Names, streets and
// words below are made up.
test("a saved calendar booking switch can't bring booking back: no calendar verdict releases a call request", () => {
  const base = { send: false, code: "never_auto", reason: "a wants call is a person's call" };
  for (const [party, intent] of [["agent", "wants_call"], ["agent", "scheduling"], ["investor", "wants_call"], ["investor", "wants_walkthrough"]]) {
    assert.equal(bookingOn().booking.enabled, false, "the saved switch reads off");
    assert.equal(releaseUnderGuard({ base, party, intent, config: bookingOn(), guard: bookingPass }).send, false, `${party}/${intent}`);
    // Even a config that never went through the normaliser.
    assert.equal(releaseUnderGuard({ base, party, intent, config: { booking: { enabled: true, calendarId: "cal1" } }, guard: bookingPass }).send, false, `${party}/${intent} raw`);
  }
  // the scheduling intents stay locked on the allowlist
  for (const intent of ["wants_call", "scheduling"]) assert.ok(!autoEligible("agent").includes(intent), intent);
});

test("an agent who asks for a call is never offered times or booked, and Matt gets the ping", async () => {
  _resetJobs();
  const { client } = ghlStub();
  const store = fakeStore();
  const saved = { ...SAVED, conversationAi: { enabled: true, booking: { enabled: true, calendarId: "cal1", calendarName: "Afternoons", slotsToOffer: 2, minLeadHours: 1 },
    parties: { agent: { autoSend: { enabled: true, intents: ["question"] } } } } };
  const now = Date.parse("2026-09-10T16:00:00Z");
  let read = 0;
  const booked = [];
  let seen = null;
  const { job } = await startReply({
    client, locationId: "LOC", saved, store, contactId: "c1", message: "can you give me a call thursday at 2?", channel: "sms", sendsEnabled: true,
    deps: { now: () => now, freeSlots: async () => { read++; return ["2026-09-11T17:00:00Z"]; },
      bookAppointment: async (args) => { booked.push(args); return { ok: true }; },
      draft: async (args) => { seen = args;
        return { ...DRAFT, intent: "wants_call", confidence: "high", propertyAddress: "12 Elm St", reply: "Sure, does Fri Sep 11 at 10:00am work?", counterAmount: 0 }; } },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(read, 0, "the calendar is never read");
  assert.equal(booked.length, 0, "nothing is booked");
  assert.equal(seen.booking, false);
  assert.doesNotMatch(seen.context.text, /TIMES YOU MAY PROPOSE|TIMES WE ALREADY OFFERED/);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.status, "handled", "a call is Matt's: no reply goes");
  assert.equal(d.reply, "");
  assert.ok(!(d.actions || []).some((a) => a.type === "book_call"));
  const pings = (await store.listContactEvents("LOC", "c1")).filter((e) => e.type === "call_wanted");
  assert.equal(pings.length, 1, "one ping for Matt");
  assert.equal(pings[0].data.when, "thursday at 2");
  assert.equal(pings[0].data.intent, "wants_call");
  assert.equal(pings[0].address, "12 Elm St");
  assert.doesNotMatch(JSON.stringify(pings[0].data), /give me a call/, "never their words");
  // The same day and the same time asked again is the same ping.
  const { job: again } = await startReply({
    client, locationId: "LOC", saved, store, contactId: "c1", message: "just checking, thursday at 2 still good to call me?", channel: "sms", sendsEnabled: true,
    deps: { now: () => now + 60000, draft: async () => ({ ...DRAFT, intent: "wants_call", confidence: "high", propertyAddress: "12 Elm St", reply: "", counterAmount: 0 }) },
  });
  await settle();
  assert.equal(again.status, "done", again.error);
  assert.equal((await store.listContactEvents("LOC", "c1")).filter((e) => e.type === "call_wanted").length, 1, "told once");
});

// Times we offered before the calendar was retired: a pick of one books
// nothing, and the reply is Matt's like any call.
test("an agent who picks a time we offered before booking was retired is booked by nobody, and Matt hears the time", async () => {
  _resetJobs();
  const { client } = ghlStub();
  const now0 = Date.parse("2026-09-10T15:00:00Z");
  const store = fakeStore([{ id: "offered1", locationId: "LOC", contactId: "c1", party: "agent", status: "sent", intent: "wants_call", reply: "Does Fri Sep 11 at 10:00am or Mon Sep 14 at 10:00am work?",
    booking: { offered: [{ iso: "2026-09-11T17:00:00Z", label: "Fri Sep 11 at 10:00am" }, { iso: "2026-09-14T17:00:00Z", label: "Mon Sep 14 at 10:00am" }] },
    createdAt: new Date(now0).toISOString(), updatedAt: new Date(now0).toISOString(), sentAt: new Date(now0).toISOString() }]);
  const saved = { ...SAVED, conversationAi: { enabled: true, booking: { enabled: true, calendarId: "cal1", calendarName: "Afternoons", slotsToOffer: 2, minLeadHours: 1 },
    parties: { agent: { autoSend: { enabled: true, intents: ["question"] } } } } };
  const booked = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved, store, contactId: "c1", message: "friday 10 works", channel: "sms", sendsEnabled: true,
    deps: { now: () => Date.parse("2026-09-10T16:00:00Z"), freeSlots: async () => ["2026-09-11T17:00:00Z"],
      bookAppointment: async (args) => { booked.push(args); return { ok: true }; },
      draft: async (args) => { assert.doesNotMatch(args.context.text, /TIMES WE ALREADY OFFERED/);
        return { ...DRAFT, intent: "scheduling", confidence: "high", reply: "Works, talk Fri Sep 11 at 10:00am.", counterAmount: 0, chosenSlot: "2026-09-11T17:00:00Z" }; } },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(booked.length, 0);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.status, "handled");
  assert.ok(!(d.actions || []).some((a) => a.type === "book_call"));
  const [ping] = (await store.listContactEvents("LOC", "c1")).filter((e) => e.type === "call_wanted");
  assert.equal(ping.data.when, "friday", "only the time words they used");
});

test("the booking rewrite is only for the words: a slot that's gone still waits for a person, with no second call", async () => {
  const { confirmBookedSlot } = await import("./reply-agent.js");
  let calls = 0;
  const guard = { kind: "booking", passed: false, checks: [{ name: "chosen_was_offered", ok: true }, { name: "chosen_still_free", ok: false, detail: "that slot is gone" }] };
  const r = await confirmBookedSlot({ draft: { reply: "Works, talk at 10.", chosenSlot: "2026-09-11T17:00:00Z" }, guard, evaluate: () => ({ passed: true }), redraft: async () => { calls++; return { reply: "x" }; } });
  assert.equal(calls, 0);
  assert.equal(r.guard, guard);
});

// A page with the heads-up emptied (notifyOnly) still drafts a reply to a
// call request; one that offers a time is written again without it, and
// waits for Matt like any call.
test("with the heads-up off, a reply to a call request that offers a time is written once more and waits for Matt", async () => {
  _resetJobs();
  const { client } = ghlStub();
  const store = fakeStore();
  const saved = { ...SAVED, conversationAi: { enabled: true, notifyOnly: [], booking: { enabled: true, calendarId: "cal1" }, parties: { agent: { autoSend: { enabled: true, intents: ["question"] } } } } };
  const fixes = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved, store, contactId: "c1", message: "when can we talk?", channel: "sms", sendsEnabled: true,
    deps: { now: () => Date.parse("2026-09-10T16:00:00Z"), freeSlots: async () => { throw new Error("must not read the calendar"); },
      draft: async (args) => {
        if (args.fix) { fixes.push(args.fix); return { ...DRAFT, intent: "wants_call", confidence: "high", reply: "Call me whenever, or text here.", counterAmount: 0 }; }
        return { ...DRAFT, intent: "wants_call", confidence: "high", reply: "How about Saturday at noon?", counterAmount: 0 };
      } },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(fixes.length, 1);
  assert.match(fixes[0].join(" · "), /promises, asks for or sets a time for a call \("How about Saturday at noon\?"\)/);
  assert.equal(d.reply, "Call me whenever, or text here.");
  assert.equal(d.status, "draft", "a call request is still Matt's");
  assert.match(d.autoSend.reason, /a wants call is a person's call/);
  assert.notEqual(d.exception?.kind, "booking");
  assert.equal((await store.listContactEvents("LOC", "c1")).filter((e) => e.type === "call_wanted").length, 1);
});


test("a decision that was already a yes is untouched", () => {
  const out = releaseUnderGuard({ base: { send: true, code: "", reason: "" }, party: "agent", intent: "question", config: bandOn(), guard: null });
  assert.equal(out.send, true);
  assert.equal(out.exception, null);
});

test("counter and acceptance still cannot be added to the auto-send allowlist", () => {
  // The band is not a second allowlist. NEVER_AUTO and autoEligible are
  // untouched, so the UI still renders a lock rather than a checkbox.
  for (const intent of GUARDED_AUTO.agent) {
    assert.ok(NEVER_AUTO.agent.includes(intent), `${intent} must stay in NEVER_AUTO`);
    assert.ok(!autoEligible("agent").includes(intent), `${intent} must never be eligible`);
  }
  const saved = normalizeConversationAi({ parties: { agent: { autoSend: { enabled: true, intents: ["counter", "acceptance", "question"] } } } });
  assert.deepEqual(saved.parties.agent.autoSend.intents, ["question"]);
});

test("re-issuing the paper and promoting a deal can never be automated", () => {
  // The band says yes in words. Both follow-on moves are ask-only, and
  // planActions forces that whatever a rule says — so "it hands off" is a
  // property of the system, not a setting somebody can change.
  for (const type of ["revise_offer_to_counter", "promote_to_deal"]) {
    assert.ok(ASK_ONLY_ACTIONS.has(type), type);
    const { auto, suggested } = planActions({
      party: "agent", intent: "counter", confidence: "high",
      playbook: { intentRules: { counter: { mode: "auto", actions: [{ type }] } } },
    });
    assert.equal(auto.length, 0, `${type} must never run on its own`);
    assert.equal(suggested.length, 1);
  }
});

/* ---------- the band, reading the book ---------- */

import { evaluateBandFor, bandReleasesToday } from "./reply-agent.js";

const BAND_OFFER = {
  id: "bo1", locationId: "LOC", contactId: "c1", address: "12 Elm St, Renton, WA",
  // Under the buyer line (70% × 500k − 85k − 10k = 255k), so the band can open.
  cashAmount: 240000, arv: 500000, repairs: 85000, status: "sent", createdAt: iso(2000),
};
const bandStore = (offers = [BAND_OFFER], drafts = []) => {
  const s = fakeStore(drafts);
  s.listOffers = async () => offers;
  s.getOffer = async (id) => offers.find((o) => o.id === id) || null;
  return s;
};
const bandCfg = normalizeConversationAi({
  enabled: true,
  parties: { agent: { counterBand: { enabled: true, dailyCap: 2 } } },
});

test("the band reads the offer book and works out the ceiling, but a counter above our number waits for a person", async () => {
  const v = await evaluateBandFor({
    store: bandStore(), locationId: "LOC", party: "agent", config: bandCfg, saved: {},
    draft: { intent: "counter", counterAmount: 250000, confidence: "high", propertyAddress: BAND_OFFER.address },
    job: { contactId: "c1", message: "seller would do $250,000" }, now: Date.now(),
  });
  assert.ok(v.ceiling > BAND_OFFER.cashAmount);
  assert.equal(v.passed, false, "Matt, 2026-10-02: the machine never goes above the number we sent");
  assert.match(v.reason, /never goes above the \$240,000 we sent/);
});

// Matt, 2026-11-04: on a grade-A house the engine priced and sent itself, the machine may come up
// in at most two moves to the walk-away, never past it (shared/walkaway.js). Every other offer
// keeps the band exactly as above.
const ENGINE_OFFER = { ...BAND_OFFER, id: "eo1", cashAmount: 335500, arv: 640000, repairs: 82500, address: "4417 Somerset Ln, Everett, WA",
  autoUnderwrite: { basis: "engine" }, pricing: { live: true, grade: "A", walkAway: 350500, moves: 0 } };
test("a counter just over a grade-A walk-away moves us halfway, released under the walk-away", async () => {
  const v = await evaluateBandFor({
    store: bandStore([ENGINE_OFFER]), locationId: "LOC", party: "agent", config: bandCfg, saved: { pricingV2: { walkaway: true } },
    draft: { intent: "counter", counterAmount: 355000, confidence: "high", propertyAddress: ENGINE_OFFER.address },
    job: { contactId: "c1", message: "Seller would do 355,000 on Somerset" }, now: Date.now(),
  });
  assert.equal(v.kind, "walkaway");
  assert.equal(v.passed, true);
  assert.equal(v.releaseAmount, 345250);
  const out = releaseUnderGuard({ base: { send: false, code: "never_auto", reason: "a counter is a person's call" }, party: "agent", intent: "counter", config: bandCfg, guard: v });
  assert.equal(out.send, true);
  assert.match(out.reason, /released under the walk-away — moving to \$345,250 against their \$355,000/);
});

test("with the walk-away switch off, an engine offer's counter waits for Matt as before", async () => {
  const v = await evaluateBandFor({
    store: bandStore([ENGINE_OFFER]), locationId: "LOC", party: "agent", config: bandCfg, saved: {},
    draft: { intent: "counter", counterAmount: 345000, confidence: "high", propertyAddress: ENGINE_OFFER.address },
    job: { contactId: "c1", message: "Seller would do 345,000" }, now: Date.now(),
  });
  assert.equal(v.kind, "counter_band");
  assert.equal(v.passed, false);
});

test("the band is not even computed when it is switched off", async () => {
  const v = await evaluateBandFor({
    store: bandStore(), locationId: "LOC", party: "agent", saved: {},
    config: normalizeConversationAi({ enabled: true }),
    draft: { intent: "counter", counterAmount: 280000, confidence: "high" },
    job: { contactId: "c1", message: "$280,000" },
  });
  assert.equal(v, null, "no verdict, and no store reads, on the ordinary path");
});

test("the band is not computed for an intent no guard can release", async () => {
  const v = await evaluateBandFor({
    store: bandStore(), locationId: "LOC", party: "agent", config: bandCfg, saved: {},
    draft: { intent: "question", counterAmount: 0, confidence: "high" },
    job: { contactId: "c1", message: "what's the address" },
  });
  assert.equal(v, null);
});

test("an agent with nothing open gets a verdict that says so rather than a ceiling", async () => {
  const v = await evaluateBandFor({
    store: bandStore([]), locationId: "LOC", party: "agent", config: bandCfg, saved: {},
    draft: { intent: "counter", counterAmount: 280000, confidence: "high" },
    job: { contactId: "c1", message: "$280,000" },
  });
  assert.equal(v.passed, false);
  assert.match(v.reason, /no open offer/);
});

test("a counter on a house they passed on, answered through the check-in, finds the offer — and waits for a person", async () => {
  // Pink Skulls Realtor, 2414 E Longfellow (2026-09-22): passed 9/10, the
  // check-in asked if the seller had moved, "we have one at 144k" inside the
  // ceiling — and the band said "no open offer to answer".
  const passed = { ...BAND_OFFER, status: "passed", statusHistory: [{ status: "passed", ts: iso(10 * 86400000) }] };
  const v = await evaluateBandFor({
    store: bandStore([passed]), locationId: "LOC", party: "agent", config: bandCfg, saved: {},
    draft: { intent: "counter", counterAmount: 250000, confidence: "high", propertyAddress: BAND_OFFER.address },
    job: { contactId: "c1", message: "I think we have one at $250,000" }, now: Date.now(),
  });
  assert.equal(v.offerId, BAND_OFFER.id, "the passed offer is still the one to answer");
  assert.doesNotMatch(v.reason, /no open offer/);
  assert.equal(v.passed, false);
  assert.match(v.reason, /never goes above/);
});

test("a house WE passed on is not revived by their counter — the band stays shut", async () => {
  const ours = { ...BAND_OFFER, status: "we_passed" };
  const v = await evaluateBandFor({
    store: bandStore([ours]), locationId: "LOC", party: "agent", config: bandCfg, saved: {},
    draft: { intent: "counter", counterAmount: 250000, confidence: "high", propertyAddress: BAND_OFFER.address },
    job: { contactId: "c1", message: "$250,000" },
  });
  assert.equal(v.passed, false);
  assert.match(v.reason, /no open offer/);
});

test("the daily cap is counted from the store, not from memory", async () => {
  // A crash loop must not hand a misconfigured setup a fresh budget.
  const today = new Date().toISOString();
  const store = bandStore(undefined, [
    { id: "d1", locationId: "LOC", status: "sent", createdAt: today, exception: { kind: "counter_band", passed: true } },
    { id: "d2", locationId: "LOC", status: "sent", createdAt: today, exception: { kind: "counter_band", passed: true } },
  ]);
  store.listReplyDrafts = async () => [
    { exception: { passed: true } }, { exception: { passed: true } }, { exception: { passed: false } },
  ];
  assert.equal(await bandReleasesToday({ store, locationId: "LOC" }), 2, "failed verdicts don't spend the budget");
  const v = await evaluateBandFor({
    store, locationId: "LOC", party: "agent", config: bandCfg, saved: {},
    draft: { intent: "counter", counterAmount: 250000, confidence: "high", propertyAddress: BAND_OFFER.address },
    job: { contactId: "c1", message: "$250,000" },
  });
  assert.equal(v.passed, false);
  assert.equal(v.checks.find((c) => !c.ok).name, "under_daily_cap");
});

test("an acceptance is judged by the acceptance guard, not the counter one", async () => {
  const cfg = normalizeConversationAi({ enabled: true, parties: { agent: { counterBand: { enabled: true, acceptance: true } } } });
  const v = await evaluateBandFor({
    store: bandStore(), locationId: "LOC", party: "agent", config: cfg, saved: {},
    draft: { intent: "acceptance", counterAmount: 0, confidence: "high", propertyAddress: BAND_OFFER.address },
    job: { contactId: "c1", message: "seller signed off" },
  });
  assert.equal(v.kind, "acceptance_band");
  assert.equal(v.passed, true, v.reason);
});

/* ---------- the re-quote toggle stands on its own ---------- */

test("switching re-quoting on is enough — it does not also need a rule wired by hand", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  store.listOffers = async () => [{ id: "o1", ...OFFERS[0] }];   // a counter on a house we offered on
  const saved = { ...SAVED, autoPricing: { enabled: true }, conversationAi: normalizeConversationAi({
    enabled: true, parties: { agent: { requote: { enabled: true } } },
  }) };
  let ran = null;
  const { job } = await startReply({
    client, locationId: "LOC", saved, store, contactId: "c1", message: "that's way too low, seller wants $340,000",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "counter", confidence: "high", counterAmount: 340000, reply: "Let me run it properly and come back to you." }),
      requoteFromAgentNumbers: async (a) => { ran = a; return { ok: true, address: "12 Elm St", from: 250000, to: 262000, floated: true }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.ok(ran, "the re-quote ran without an intent rule");
  const d = await store.getReplyDraft(job.draftId);
  assert.ok(d.actions.some((a) => a.type === "requote_from_agent_numbers" && a.status === "done"));
});

test("a re-quote the model was unsure about waits for a person", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  store.listOffers = async () => [{ id: "o1", ...OFFERS[0] }];   // a counter on a house we offered on
  const saved = { ...SAVED, conversationAi: normalizeConversationAi({
    enabled: true, parties: { agent: { requote: { enabled: true } } },
  }) };
  let ran = false;
  const { job } = await startReply({
    client, locationId: "LOC", saved, store, contactId: "c1", message: "hmm",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "counter", confidence: "low", reply: "Let me check." }),
      requoteFromAgentNumbers: async () => { ran = true; return { ok: true }; },
    },
  });
  await settle();
  assert.equal(ran, false, "re-pricing the wrong house on a misread is the expensive failure");
  const d = await store.getReplyDraft(job.draftId);
  assert.ok(d.actions.some((a) => a.type === "requote_from_agent_numbers" && a.mode === "ask"));
});

/* ---------- a price on a house we never priced is their ask ---------- */

test("a seller's floor on a house with no offer is a new property: underwrite at their number, no counter hold", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();                       // nothing on file for this agent
  const uw = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_NOW, store, contactId: "c1", message: "My seller is not looking to sell less than 450k",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "counter", confidence: "high", counterAmount: 450000,
        propertyAddress: "11040 14th Ave SW, Seattle, WA 98146",
        reply: "Understood. Is it much of a project, or in decent shape? I'll run it by underwriting today and come back to you." }),
      startUnderwrite: async (args) => { uw.push(args); return { job: { id: "uw-1", dryRun: false } }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.intent, "new_property");
  assert.ok(!(d.flags || []).some((f) => /a counter is a person's call/.test(f)), (d.flags || []).join(" · "));
  assert.equal(uw.length, 1, "the underwrite starts");
  assert.equal(uw[0].address, "11040 14th Ave SW, Seattle, WA 98146");
  assert.equal(uw[0].askingPrice, 450000, "their floor is the asking price");
});

test("the same words on a house we already offered on stay a counter", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  store.listOffers = async () => [{ id: "o1", ...OFFERS[0] }];
  const uw = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_NOW, store, contactId: "c1", message: "My seller is not looking to sell less than 450k",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "counter", confidence: "high", counterAmount: 450000, reply: "Let me run 450k by my partner today." }),
      startUnderwrite: async (args) => { uw.push(args); return { job: { id: "uw-1" } }; },
    },
  });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.intent, "counter");
  assert.equal(uw.length, 0);
});

test("re-quoting stays off unless the operator switched it on", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  let ran = false;
  const { job } = await startReply({
    client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "way too low",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "counter", confidence: "high", reply: "Let me check." }),
      requoteFromAgentNumbers: async () => { ran = true; return { ok: true }; },
    },
  });
  await settle();
  assert.equal(ran, false);
});

/* ---------- the guarded dataroom invite ---------- */

test("an evaluating buyer whose buy box fits gets the dataroom link on its own; a cold ask still asks", async () => {
  _resetJobs();
  const { client } = ghlStub();
  client.call = ((orig) => async (path, opts) => {
    if (/^\/contacts\/c1$/.test(path)) return { contact: { id: "c1", firstName: "Ravi", lastName: "Patel", tags: ["investor"] } };
    return orig(path, opts);
  })(client.call);
  const store = fakeStore();
  const saved = { ...SAVED, conversationAi: { enabled: true, parties: { investor: { autoSend: { enabled: true, intents: ["interested"] } } } } };
  const invites = [];
  const deps = {
    draft: async () => ({ ...DRAFT, intent: "interested", confidence: "high", reply: "Sending the package over now.", propertyAddress: "22018 76th Ave W", counterAmount: 0 }),
    dataroomInviteGuard: async ({ addressHint }) => (addressHint ? { ok: true, address: "22018 76th Ave W", score: 100 } : { ok: false, reason: "" }),
    issueDataroomInvite: async (a) => { invites.push(a); return { sent: true, address: "22018 76th Ave W" }; },
  };
  const { job } = await startReply({ client, locationId: "LOC", saved, store, contactId: "c1", message: "send me the details on 76th", channel: "sms", sendsEnabled: true, deps });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  const act = d.actions.find((a) => a.type === "send_dataroom_invite");
  assert.ok(act, "the guarded invite was planned");
  assert.equal(act.mode, "auto");
  assert.equal(act.status, "done");
  assert.equal(invites.length, 1);

  // the guard says no with a reason → a suggestion, not a send
  _resetJobs();
  const store2 = fakeStore();
  const { job: job2 } = await startReply({ client, locationId: "LOC", saved, store: store2, contactId: "c1", message: "send me the details on 76th", channel: "sms", sendsEnabled: true,
    deps: { ...deps, dataroomInviteGuard: async () => ({ ok: false, reason: "buy box is a 33% fit", address: "22018 76th Ave W" }) } });
  await settle();
  const d2 = await store2.getReplyDraft(job2.draftId);
  assert.equal(d2.actions.find((a) => a.type === "send_dataroom_invite"), undefined);
  const sug = d2.actions.find((a) => a.type === "suggest_dataroom_invite");
  assert.equal(sug.mode, "ask");
  assert.match(sug.why, /33% fit/);
  assert.equal(invites.length, 1, "nothing more was sent");
});

test("sending a blast draft records blast_sent and the buyer's lastBlastAt", async () => {
  const open = { ...openDraft(), party: "investor", intent: "blast_open", contactName: "Ravi", inbound: "",
    outbound: { kind: "blast_open", offerId: "o1", address: "22018 76th Ave W, Edmonds, WA", label: "dispo-22018-76th-ave-w" }, propertyAddress: "22018 76th Ave W, Edmonds, WA" };
  const store = fakeStore([open]);
  const marks = [];
  store.setInvestorStatus = async (_l, id, patch) => { marks.push([id, patch]); };
  const client = { call: async () => ({ messageId: "m1" }) };
  await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true, auto: true });
  const ev = await store.listContactEvents("LOC", "c1", { types: ["blast_sent"] });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].offerId, "o1");
  assert.equal(ev[0].dedupeKey, "blast:o1:c1");
  assert.equal(ev[0].data.via, "app");
  assert.equal(marks.length, 1);
  assert.ok(marks[0][1].lastBlastAt);
});

/* ---------- a phone call as the inbound ---------- */

test("a call transcript runs the pipeline: intent and numbers from what they said, a call_summary event, a text after the call that waits for its own allowlist slot", async () => {
  _resetJobs();
  const { client, notes } = ghlStub();
  const store = fakeStore();
  store.listOffers = async () => OFFERS;
  const transcript = "US: hey Dana, how's the seller on Elm?\nTHEM: honestly they'd take four twenty five if you can close in two weeks. Roof is shot though.";
  let seen;
  const saved = { ...SAVED, conversationAi: { enabled: true, parties: { agent: { autoSend: { enabled: true, intents: ["question", "counter"] } } } } };
  const { job } = await startReply({
    client, locationId: "LOC", saved, store, contactId: "c1", message: transcript, channel: "sms", sendsEnabled: true,
    inboundKind: "call", call: { messageId: "m-call", direction: "outbound", at: "2026-09-10T17:50:00Z", durationSec: 190, dedupeKey: "call:m-call", transcript },
    deps: { draft: async (args) => { seen = args; return { ...DRAFT, intent: "question", reply: "Good talking just now. I'll run Elm at that number with the roof and text you by tomorrow.", counterAmount: 0, propertyAddress: "12 Elm St", summary: "Seller would take 425k with a 2-week close; roof needs replacing." }; } },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(seen.inboundKind, "call");
  assert.equal(seen.call.direction, "outbound");
  assert.equal(seen.message, transcript, "the model reads the whole transcript");
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.inboundKind, "call");
  assert.match(d.inbound, /^\(call, 3 min\) US: hey Dana/);
  assert.equal(d.call.messageId, "m-call");
  // question is allowlisted, but the text after a call is its own slot
  assert.equal(d.status, "draft");
  assert.match(d.autoSend.reason, /text after a call is not on the auto-send list/);
  const ev = await store.listContactEvents("LOC", "c1", { types: ["call_summary"] });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].dedupeKey, "call:m-call");
  assert.equal(ev[0].data.intent, "question");
  assert.match(ev[0].data.summary, /425k/);
  assert.ok(notes.length >= 1);

  // with the slot ticked it schedules like any reply
  _resetJobs();
  const store2 = fakeStore(); store2.listOffers = async () => OFFERS;
  const saved2 = { ...SAVED, conversationAi: { enabled: true, parties: { agent: { autoSend: { enabled: true, intents: ["question", "call_followup"] } } } } };
  const { job: j2 } = await startReply({ client, locationId: "LOC", saved: saved2, store: store2, contactId: "c1", message: transcript, channel: "sms", sendsEnabled: true,
    inboundKind: "call", call: { messageId: "m-call-2", direction: "inbound", at: "2026-09-10T18:50:00Z", durationSec: 60, transcript },
    deps: { draft: async () => ({ ...DRAFT, intent: "question", reply: "Thanks for the call, numbers by tomorrow.", counterAmount: 0 }) } });
  await settle();
  assert.equal((await store2.getReplyDraft(j2.draftId)).status, "scheduled");

  // "stop" inside a transcript is a word, not an opt-out
  _resetJobs();
  const store3 = fakeStore(); store3.listOffers = async () => OFFERS;
  const { job: j3 } = await startReply({ client, locationId: "LOC", saved, store: store3, contactId: "c1", message: "THEM: we had to stop the inspection halfway, can you call back tomorrow", channel: "sms", sendsEnabled: true,
    inboundKind: "call", call: { messageId: "m-call-3", direction: "inbound", at: "2026-09-10T19:50:00Z", durationSec: 60 },
    deps: { draft: async () => ({ ...DRAFT, intent: "wants_call", reply: "Will do, I'll call tomorrow morning.", counterAmount: 0 }) } });
  await settle();
  assert.equal(j3.status, "done", j3.error);
  assert.equal((await store3.getReplyDraft(j3.draftId)).intent, "wants_call");
});

/* ---------- the self-driving negotiation: counters under the ceiling, the first no ---------- */

import { autoAcceptCeiling } from "./shared/auto-accept.js";

const NEGOTIATION_OFFER = {
  id: "o1", locationId: "LOC", contactId: "c1", address: "12 Elm St, Seattle, WA 98101", status: "sent",
  arv: 600000, repairs: 50000, cashAmount: 300000, createdAt: new Date().toISOString(),
};
const bandSaved = () => ({
  ...STARTER_SAVED,
  conversationAi: { ...STARTER_SAVED.conversationAi, parties: { ...STARTER_SAVED.conversationAi.parties,
    agent: { ...STARTER_SAVED.conversationAi.parties.agent, counterBand: { enabled: true, dailyCap: 2, acceptance: false, maxAmount: 0 } } } },
});
const negotiationStore = (offer) => {
  const store = fakeStore();
  store.listOffers = async () => [offer];
  store.getOffer = async () => offer;
  return store;
};

test("a counter under the ceiling is never taken by itself: nothing re-issued, nothing sent, it waits for a person", async () => {
  _resetJobs();
  const ceiling = autoAcceptCeiling({ offer: NEGOTIATION_OFFER, settings: bandSaved() }).ceiling;
  assert.ok(ceiling > NEGOTIATION_OFFER.cashAmount, `the fixture needs room under the ceiling (got ${ceiling})`);
  const amount = Math.min(ceiling, NEGOTIATION_OFFER.cashAmount + 10000);
  const { client } = ghlStubFor(["agent"]);
  const store = negotiationStore(NEGOTIATION_OFFER);
  const order = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: bandSaved(), store, contactId: "c1", sendsEnabled: true,
    message: `seller would do ${amount / 1000}k on 12 Elm`,
    deps: {
      draft: async () => ({ ...DRAFT, intent: "counter", confidence: "high", needsHuman: false, counterAmount: amount,
        reply: "Let me look at that and get back to you this afternoon.", propertyAddress: "12 Elm St" }),
      reviseOfferToCounter: async ({ amount: a }) => { order.push(["revise", a]); return { ok: true, address: "12 Elm St", amount: a }; },
      sendOfferDocs: async ({ afterCounter }) => { order.push(["send", afterCounter]); return { ok: true, address: "12 Elm St", channels: ["sms"] }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.deepEqual(order, [], "no paper re-issued above the number we sent, and none sent");
  assert.doesNotMatch(d.reply, /works for us|Sending the updated offer/);
  assert.equal(d.status, "draft", d.autoSend?.reason);
  assert.equal(d.exception?.passed, false);
  assert.match(d.exception?.reason || "", /never goes above the \$300,000 we sent/);
});

test("a counter just over the ceiling no longer goes out at our max by itself — on Woodcrest that raised a signed 386k to 402.5k", async () => {
  // Matt, 2026-09-14 had it countering back at the ceiling automatically;
  // 2026-10-02, after Woodcrest: "we need to stick with our prev numbers".
  _resetJobs();
  const ceiling = autoAcceptCeiling({ offer: NEGOTIATION_OFFER, settings: bandSaved() }).ceiling;
  const theirs = ceiling + 15000;   // over, but inside the 10% margin
  const { client } = ghlStubFor(["agent"]);
  const store = negotiationStore(NEGOTIATION_OFFER);
  const order = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: bandSaved(), store, contactId: "c1", sendsEnabled: true,
    message: `seller would do ${theirs / 1000}k on 12 Elm`,
    deps: {
      draft: async () => ({ ...DRAFT, intent: "counter", confidence: "high", needsHuman: false, counterAmount: theirs,
        reply: "Let me look at that and get back to you this afternoon.", propertyAddress: "12 Elm St" }),
      reviseOfferToCounter: async ({ amount: a }) => { order.push(["revise", a]); return { ok: true, address: "12 Elm St", amount: a }; },
      sendOfferDocs: async ({ afterCounter }) => { order.push(["send", afterCounter]); return { ok: true, address: "12 Elm St", channels: ["sms"] }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.deepEqual(order, [], "nothing re-issued at the ceiling, nothing sent");
  assert.doesNotMatch(d.reply, /Best we can do/);
  assert.equal(d.status, "draft", d.autoSend?.reason);
  assert.equal(d.exception?.counterBack, false);
  assert.match(d.exception?.reason || "", /never goes above the \$300,000 we sent/);
});

// 2026-10-15: one just over our max is close enough for a call (a person's
// counter, never a pass by text); one well past it is still their pass.
test("after we came back at our max, a counter well over it is their pass — no second round; one just over it is a call", async () => {
  const run = async (theirs) => {
    _resetJobs();
    const ceiling = autoAcceptCeiling({ offer: NEGOTIATION_OFFER, settings: bandSaved() }).ceiling;
    const offer = { ...NEGOTIATION_OFFER, cashAmount: ceiling - 1000, counterBand: { at: new Date().toISOString(), acceptedAt: new Date().toISOString(), amount: ceiling } };
    const { client } = ghlStubFor(["agent"]);
    const store = negotiationStore(offer);
    const { job } = await startReply({
      client, locationId: "LOC", saved: bandSaved(), store, contactId: "c1", sendsEnabled: true,
      message: `they still need ${Math.round(theirs(ceiling) / 1000)}k`,
      deps: {
        draft: async () => ({ ...DRAFT, intent: "counter", confidence: "high", needsHuman: false, counterAmount: theirs(ceiling),
          reply: "Let me check.", propertyAddress: "12 Elm St" }),
        setOfferStatus: async ({ status }) => ({ ok: true, address: offer.address, status }),
      },
    });
    await settle();
    return store.getReplyDraft(job.draftId);
  };
  const far = await run((ceiling) => Math.round(ceiling * 1.15 / 1000) * 1000);
  assert.equal(far.intent, "rejection", far.summary);
  assert.ok(far.actions.some((a) => a.type === "mark_offer_passed"), `filed as their pass: ${far.actions.map((a) => a.type)}`);
  const near = await run((ceiling) => ceiling + 5000);
  assert.equal(near.intent, "counter", near.summary);
  assert.ok(!near.actions.some((a) => a.type === "mark_offer_passed"));
  assert.notEqual(near.status, "scheduled");
});

test("the first no on a live offer asks for their number without filing it dead; the second no closes it", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const offer = { ...NEGOTIATION_OFFER };
  const store = negotiationStore(offer);
  const noted = [];
  const deps = {
    draft: async () => ({ ...DRAFT, intent: "rejection", confidence: "high", reply: "Any chance they'd counter?", propertyAddress: "12 Elm St" }),
    noteFirstDecline: async ({ offerId }) => { noted.push(offerId); offer.declinedOnce = { at: new Date().toISOString() }; return { ok: true, address: offer.address }; },
    setOfferStatus: async () => ({ ok: true, address: offer.address, status: "passed" }),
  };
  const { job } = await startReply({ client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: "too aggressive, they're not interested", deps });
  await settle();
  const d1 = await store.getReplyDraft(job.draftId);
  const types1 = d1.actions.map((a) => a.type);
  assert.ok(!types1.includes("mark_offer_passed"), `not filed dead on the first no: ${types1}`);
  assert.ok(!d1.actions.some((a) => (a.tags || []).includes("tier-3")), "not tagged Tier 3 on the first no");
  assert.equal(d1.actions.find((a) => a.type === "note_first_decline")?.status, "done");
  assert.deepEqual(noted, ["o1"]);

  _resetJobs();
  const { job: j2 } = await startReply({ client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: "no, there's no number", deps });
  await settle();
  const d2 = await store.getReplyDraft(j2.draftId);
  const types2 = d2.actions.map((a) => a.type);
  assert.ok(types2.includes("mark_offer_passed"), `the second no closes it: ${types2}`);
  assert.ok(!types2.includes("note_first_decline"));
});

// 4621 S Sheridan Ave (2026-09-15): "That one is already sold." was read as a
// first no, and the offer stayed open until a person cleaned it up on 9/29.
// Matt, 2026-10-02: a house that sold is no longer available — "we passed is
// like we intentionally said no", and their pass is a no from the seller.
test("an agent saying the house sold marks it no longer available — not their pass, and no 'what would the seller take?'", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const offer = { ...NEGOTIATION_OFFER };
  const store = negotiationStore(offer);
  const statuses = [];
  const noted = [];
  const deps = {
    draft: async () => ({ ...DRAFT, intent: "rejection", confidence: "high", reply: "Ah, we were too late on that one. What else is sitting that needs work?", propertyAddress: "12 Elm St" }),
    noteFirstDecline: async ({ offerId }) => { noted.push(offerId); return { ok: true, address: offer.address }; },
    setOfferStatus: async ({ status }) => { statuses.push(status); return { ok: true, address: offer.address, status, stopped: 1 }; },
  };
  const { job } = await startReply({ client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: "That one is already sold", deps });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  const types = d.actions.map((a) => a.type);
  const gone = d.actions.find((a) => a.type === "mark_offer_unavailable");
  assert.equal(gone?.status, "done", `${types}`);
  assert.match(gone.detail || "", /marked no longer available — 1 queued text about it stopped/);
  assert.ok(!types.includes("mark_offer_passed"), `not their pass: ${types}`);
  assert.ok(!types.includes("note_first_decline"), "no 'any chance they'd counter?' on a house that sold");
  assert.ok(!d.actions.some((a) => (a.tags || []).includes("tier-3")), "a house that sold says nothing about the agent");
  assert.deepEqual(statuses, ["unavailable"]);
  assert.deepEqual(noted, []);

  // The seller saying no is still a no — the first one asks for their number.
  _resetJobs();
  const asks = { ...deps, draft: async () => ({ ...DRAFT, intent: "rejection", confidence: "high", reply: "Any chance they'd counter?", propertyAddress: "12 Elm St" }) };
  const { job: j2 } = await startReply({ client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: "too low, the seller isn't interested", deps: asks });
  await settle();
  const d2 = await store.getReplyDraft(j2.draftId);
  assert.ok(d2.actions.some((a) => a.type === "note_first_decline"), `${d2.actions.map((a) => a.type)}`);
  assert.ok(!d2.actions.some((a) => a.type === "mark_offer_unavailable"));
});

// 1638 119th St S (2026-10-13): the agent said no, the reply said goodbye
// ("keep us in mind"), and the offer was only stamped as a first no. Nothing
// would ever ask for their number, so no second no came, the offer stayed
// "sent", and the 7am card sweep moved him to Offer Out.
test("a no the bot answers with goodbye, not an ask for their number, closes the offer", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const offer = { ...NEGOTIATION_OFFER };
  const store = negotiationStore(offer);
  const noted = [];
  const statuses = [];
  const deps = {
    draft: async () => ({ ...DRAFT, intent: "rejection", confidence: "high",
      reply: "Got it, appreciate you looking at it. Keep us in mind for the next one. Anything else sitting on your desk?", propertyAddress: "12 Elm St" }),
    noteFirstDecline: async ({ offerId }) => { noted.push(offerId); return { ok: true, address: offer.address }; },
    setOfferStatus: async ({ status }) => { statuses.push(status); return { ok: true, address: offer.address, status }; },
  };
  const { job } = await startReply({ client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: "too low, the seller isn't interested", deps });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  const types = d.actions.map((a) => a.type);
  assert.ok(types.includes("mark_offer_passed"), `their no closes it: ${types}`);
  assert.ok(!types.includes("note_first_decline"), `no first-no stamp when nothing asks for their number: ${types}`);
  assert.deepEqual(noted, []);
});

test("an agent whose seller already has an offer in short-sale approval marks the house no longer available", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const offer = { ...NEGOTIATION_OFFER };
  const store = negotiationStore(offer);
  const noted = [];
  const statuses = [];
  const deps = {
    draft: async () => ({ ...DRAFT, intent: "rejection", confidence: "high",
      reply: "Got it, sounds like that one's locked up already. If it falls through keep us in mind.", propertyAddress: "12 Elm St" }),
    noteFirstDecline: async ({ offerId }) => { noted.push(offerId); return { ok: true, address: offer.address }; },
    setOfferStatus: async ({ status }) => { statuses.push(status); return { ok: true, address: offer.address, status, stopped: 0 }; },
  };
  const { job } = await startReply({ client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: "There's already an offer at 340 working through the short sale process", deps });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  const types = d.actions.map((a) => a.type);
  assert.equal(d.actions.find((a) => a.type === "mark_offer_unavailable")?.status, "done", `${types}`);
  assert.ok(!types.includes("mark_offer_passed"), `not their pass: ${types}`);
  assert.ok(!types.includes("note_first_decline"), `${types}`);
  assert.deepEqual(statuses, ["unavailable"]);
  assert.deepEqual(noted, []);
});

// Matt, 2026-09-14: "if we counter and they say no, mark as 'they passed'."
// Once we've come back with a new number, their no is the answer to it.
for (const [what, moved] of [
  ["re-quoted them on their numbers", { requotes: [{ at: "2026-09-14T19:00:00Z", from: 477250, to: 497250 }] }],
  ["re-issued the offer under the counter band", { counterBand: { acceptedAt: "2026-09-14T19:00:00Z", amount: 497250 } }],
]) {
  test(`a no after we ${what} files the offer as they passed, with no second ask`, async () => {
    _resetJobs();
    const { client } = ghlStubFor(["agent"]);
    const offer = { ...NEGOTIATION_OFFER, ...moved };
    const store = negotiationStore(offer);
    const noted = [];
    const deps = {
      draft: async () => ({ ...DRAFT, intent: "rejection", confidence: "high", reply: "Understood, thanks for the look.", propertyAddress: "12 Elm St" }),
      noteFirstDecline: async ({ offerId }) => { noted.push(offerId); return { ok: true, address: offer.address }; },
      setOfferStatus: async () => ({ ok: true, address: offer.address, status: "passed" }),
    };
    const { job } = await startReply({ client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: "still no, that doesn't work", deps });
    await settle();
    const d = await store.getReplyDraft(job.draftId);
    const types = d.actions.map((a) => a.type);
    assert.ok(types.includes("mark_offer_passed"), `their no closes it: ${types}`);
    assert.ok(!types.includes("note_first_decline"), "no second 'any chance they'd counter?'");
    assert.deepEqual(noted, []);
  });
}

/* ---------- a no with their numbers in it: re-quote before filing it dead ---------- */

// Thomas Rinow, 2026-09-14: "Even at 60 in repairs we're well over your
// price." "Mark passed" ran before the re-quote, the offer closed, and the
// re-quote found "no open offer to re-quote". The re-quote goes first now.
const requoteSaved = () => ({
  ...STARTER_SAVED,
  conversationAi: { ...STARTER_SAVED.conversationAi, parties: { ...STARTER_SAVED.conversationAi.parties,
    agent: { ...STARTER_SAVED.conversationAi.parties.agent, requote: { enabled: true, maxPerOffer: 1, maxArvLiftPct: 10, maxRepairCutPct: 25 } } } },
});

test("a no that brings a new number of ours holds the offer open: re-quote first, no passed, no Tier 3", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const offer = { ...NEGOTIATION_OFFER, declinedOnce: { at: "2026-09-14T19:00:00Z" } };   // a second no, on its own
  const store = negotiationStore(offer);
  const order = [];
  const deps = {
    draft: async () => ({ ...DRAFT, intent: "rejection", confidence: "high", propertyAddress: "12 Elm St",
      reply: "Understood. Let me re-run it on your numbers.", agentRehab: 30000 }),
    requoteFromAgentNumbers: async () => { order.push("requote"); return { ok: true, address: offer.address, from: 300000, to: 320000, floated: true }; },
    setOfferStatus: async ({ status }) => { order.push(`status:${status}`); return { ok: true, address: offer.address, status }; },
  };
  const { job } = await startReply({ client, locationId: "LOC", saved: { ...requoteSaved(), autoPricing: { enabled: true } }, store, contactId: "c1", message: "even at 30 in repairs you're well under", deps });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(order[0], "requote", `the re-quote runs before anything that closes the offer: ${order}`);
  assert.ok(!order.includes("status:passed"), `not filed dead while our new number is out: ${order}`);
  assert.equal(d.actions.find((a) => a.type === "mark_offer_passed")?.status, "skipped");
  assert.ok(!d.actions.some((a) => a.status === "done" && (a.tags || []).includes("tier-3")), "not tagged Tier 3");
});

test("with automatic pricing off, a no with their numbers in it leaves the offer open and the re-quote for you to press", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const offer = { ...NEGOTIATION_OFFER, declinedOnce: { at: "2026-09-14T19:00:00Z" } };
  const store = negotiationStore(offer);
  const order = [];
  const deps = {
    draft: async () => ({ ...DRAFT, intent: "rejection", confidence: "high", propertyAddress: "12 Elm St", reply: "Understood, thanks.", agentRehab: 30000 }),
    requoteFromAgentNumbers: async ({ byPerson }) => { order.push(byPerson ? "requote" : "asked"); return { ok: false, waitsForYou: true, reason: "on their numbers it comes to $320,000 (ours is $300,000): re-quote it if you agree" }; },
    setOfferStatus: async ({ status }) => { order.push(`status:${status}`); return { ok: true, address: offer.address, status }; },
  };
  const { job } = await startReply({ client, locationId: "LOC", saved: requoteSaved(), store, contactId: "c1", message: "even at 30 in repairs you're well under", deps });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.deepEqual(order, ["asked"], "nothing re-priced, nothing closed");
  const requote = d.actions.find((a) => a.type === "requote_from_agent_numbers");
  assert.equal(requote.mode, "ask");
  assert.match(requote.why, /\$320,000/);
  assert.equal(d.actions.find((a) => a.type === "mark_offer_passed")?.status, "skipped");
});

test("a no with nothing to re-quote on still closes the offer", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const offer = { ...NEGOTIATION_OFFER, declinedOnce: { at: "2026-09-14T19:00:00Z" } };
  const store = negotiationStore(offer);
  const order = [];
  const deps = {
    draft: async () => ({ ...DRAFT, intent: "rejection", confidence: "high", propertyAddress: "12 Elm St", reply: "Understood, thanks." }),
    requoteFromAgentNumbers: async () => { order.push("requote"); return { ok: false, reason: "nothing new from them to re-quote on" }; },
    setOfferStatus: async ({ status }) => { order.push(`status:${status}`); return { ok: true, address: offer.address, status }; },
  };
  const { job } = await startReply({ client, locationId: "LOC", saved: requoteSaved(), store, contactId: "c1", message: "no, doesn't work", deps });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.deepEqual(order, ["requote", "status:passed"]);
  assert.equal(d.actions.find((a) => a.type === "mark_offer_passed")?.status, "done");
});

/* ---------- tiers: turnkey is not Tier 1, and a new house runs Tier 1 again ---------- */

/* ---------- a counter far past what we'd pay is their pass ---------- */

// Jesse Roach, 2026-09-14: "Their lowest at this time is $700k" on a $550k
// offer. NEGOTIATION_OFFER: cash $300k, ARV $600k, repairs $50k → ceiling
// 70% × 600k − 50k − 10k = $360k, so the pass line is $396k (10% over).
const counterAt = async (amount) => {
  _resetJobs();
  const { client } = ghlStubFor(["agent", "tier-1"]);
  const offer = { ...NEGOTIATION_OFFER };
  const store = negotiationStore(offer);
  const statuses = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1",
    message: `They can't take that offer. Their lowest at this time is $${amount.toLocaleString("en-US")}.`,
    deps: {
      draft: async () => ({ ...DRAFT, intent: "counter", confidence: "high", counterAmount: amount, propertyAddress: "12 Elm St",
        reply: "Understood. Let me run that by my partner and get back to you this afternoon." }),
      setOfferStatus: async ({ status }) => { statuses.push(status); return { ok: true, address: offer.address, status }; },
    },
  });
  await settle();
  return { job, d: await store.getReplyDraft(job.draftId), statuses };
};

test("a counter more than 10% over the most we'd pay is filed as their pass, with a reply that names no number", async () => {
  const { job, d, statuses } = await counterAt(450000);
  assert.equal(job.status, "done", job.error);
  assert.equal(d.intent, "rejection");
  assert.ok(statuses.includes("passed"), `offer marked passed: ${statuses}`);
  assert.ok(!statuses.includes("countered"));
  assert.ok(d.actions.some((a) => a.status === "done" && (a.tags || []).includes("tier-3")), "moved to Tier 3");
  assert.doesNotMatch(d.reply, /partner|get back/, "no promise to come back with a number");
  assert.doesNotMatch(d.reply, /\$|\d{3}/, "names no number of ours");
  assert.ok(!(d.flags || []).some((f) => /a counter is a person's call/.test(f)), (d.flags || []).join(" · "));
});

// Melissa W., 2026-10-20: 311 R St NE was already passed on 10/17, and
// every text that repeated the seller's 600k drew the same goodbye — three in
// 25 minutes, the last one to "What would you offer on the Auburn home?".
const farCounter = async ({ offer = NEGOTIATION_OFFER, message }) => {
  _resetJobs();
  const { client } = ghlStubFor(["agent", "tier-1"]);
  const store = negotiationStore(offer);
  const statuses = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true, message,
    deps: {
      draft: async () => ({ ...DRAFT, intent: "counter", confidence: "high", counterAmount: 450000, propertyAddress: "12 Elm St",
        reply: "Thanks for checking. Let me look at it again and come back to you." }),
      setOfferStatus: async ({ status }) => { statuses.push(status); return { ok: true, address: offer.address, status }; },
    },
  });
  await settle();
  return { job, d: await store.getReplyDraft(job.draftId), statuses };
};

test("an agent who repeats the seller's number on a house we already passed doesn't get the same goodbye again", async () => {
  const passed = { ...NEGOTIATION_OFFER, status: "passed", statusAt: new Date(Date.now() - 3 * 86400000).toISOString() };
  const { job, d, statuses } = await farCounter({ offer: passed, message: "On 12 Elm he'd like north of $450k, but I'm pretty sure he'll take it." });
  assert.equal(job.status, "done", job.error);
  assert.doesNotMatch(d.reply, /too far apart on this one, so I'll pass/);
  assert.notEqual(d.status, "sent", "it waits for a person");
  assert.equal(d.needsHuman, true);
  assert.match(d.humanReason, /already passed/);
  assert.ok(!statuses.length, `nothing re-filed: ${statuses}`);
});

test("an agent who asks what we'd offer gets a person, not the goodbye", async () => {
  const { d, statuses } = await farCounter({ message: "What would you offer on 12 Elm, I know she will ask me? I understand $450k is too high for you." });
  assert.doesNotMatch(d.reply, /too far apart on this one, so I'll pass/);
  assert.notEqual(d.status, "sent");
  assert.match(d.humanReason, /asked what we'd offer/);
  assert.ok(!statuses.includes("passed"));
});

test("a far counter in a text that's also about another house gets a person, not the goodbye", async () => {
  const { d } = await farCounter({ message: "12 Elm seller wants $450k. Also 77 Oak Ave in Renton is a different seller asking 650k." });
  assert.doesNotMatch(d.reply, /too far apart on this one, so I'll pass/);
  assert.notEqual(d.status, "sent");
  assert.match(d.humanReason, /Oak Ave/);
});

test("a far counter about the one house, asking nothing, still gets the goodbye once", async () => {
  const { d, statuses } = await farCounter({ message: "They can't take that offer. Their lowest at this time is $450k." });
  assert.match(d.reply, /too far apart on this one, so I'll pass/);
  assert.ok(statuses.includes("passed"));
});

import { asksOurNumber } from "./shared/conversation-ai.js";

test("asksOurNumber hears an agent asking what we'd pay, and nothing else", () => {
  for (const s of ["What would you offer on the Auburn home, I know she will ask me?", "Is your ceiling 195k on it?",
    "what's your best number", "How high could you go?", "Where would you be on it?", "what can u do on 715"]) {
    assert.equal(asksOurNumber(s), true, s);
  }
  for (const s of ["Their lowest at this time is $700k.", "What do you think of this home?", "Would the seller take 450?",
    "He would like to get 600k. You are welcome to tour it.", "What are you planning to do with the ADU?"]) {
    assert.equal(asksOurNumber(s), false, s);
  }
});

import { floorFirmness } from "./reply-agent.js";

test("floorFirmness tells a wall from an opening", () => {
  assert.equal(floorFirmness("Nope. He won't entertain anything under 450k"), "firm");
  assert.equal(floorFirmness("That won't work. No need to submit an offer below $529k but thanks."), "firm");
  assert.equal(floorFirmness("If you were more around $460k we would consider it most likely."), "soft");
  assert.equal(floorFirmness("If your number starts with an eight, I can probably make something work."), "soft");
  assert.equal(floorFirmness("Their lowest at this time is $700k."), "plain");
  assert.equal(floorFirmness("I could get them to 950 but no way on that number"), "soft", "a number they can deliver is an opening");
  assert.equal(floorFirmness("I can probably get the seller down to 610"), "soft");
  assert.equal(floorFirmness("Seller needs 1.2M, can't go any less."), "firm");
  assert.equal(floorFirmness("Seller can’t go lower"), "firm");
  assert.equal(floorFirmness("They cannot take less than 450"), "firm");
  assert.equal(floorFirmness("He won’t go any lower"), "firm");
});

test("a soft floor far over ours keeps the negotiation open: their number filed, another look promised, no rehab asked for", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent", "tier-1"]);
  const offer = { ...NEGOTIATION_OFFER };
  const store = negotiationStore(offer);
  const statuses = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1",
    message: "Yes, that offer is still way below what we would be willing to accept. If you were more around $430k we would consider it most likely.",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "counter", confidence: "high", counterAmount: 430000, propertyAddress: "12 Elm St",
        reply: "Understood. Let me run that by my partner and get back to you this afternoon." }),
      setOfferStatus: async ({ status }) => { statuses.push(status); return { ok: true, address: offer.address, status }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.intent, "question");
  assert.match(d.reply, /take another look/);
  assert.doesNotMatch(d.reply, /worth|budget|the work/, "we run our own numbers");
  assert.doesNotMatch(d.reply, /\$|\d{3}/, "names no number of ours");
  assert.ok(statuses.includes("countered"), `their number filed: ${statuses}`);
  assert.ok(!statuses.includes("passed"));
});

test("a confident 'other' that asks nothing of us is acknowledged instead of sitting; an unsure one still waits", async () => {
  _resetJobs();
  const run = async (over) => {
    _resetJobs();   // the same text three times would read as a duplicate
    const { client } = ghlStubFor(["agent"]);
    const store = fakeStore();
    const { job } = await startReply({
      client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1",
      message: "253-833-4661 Park Manager  Best time to call is morning",
      deps: { draft: async () => ({ ...DRAFT, intent: "other", confidence: "high", needsHuman: false,
        reply: "Got it, thanks. I'll reach out to her.", summary: "Gave the park manager's number; call in the morning.", ...over }) },
    });
    for (let i = 0; i < 40 && job.status === "running"; i++) await settle();
    return store.getReplyDraft(job.draftId);
  };
  assert.equal((await run({})).intent, "question");
  assert.equal((await run({ needsHuman: true })).intent, "other");
  assert.equal((await run({ confidence: "medium" })).intent, "other");
});

test("'I'll check back this Wednesday' and 'an email I can send properties to' are both remembered as check-ins", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const rows = [];
  const orig = store.appendContactEvents?.bind(store);
  store.getContactProfile ??= async () => null;
  store.upsertContactProfile ??= async () => ({});
  store.appendContactEvents = async (loc, id, add) => { rows.push(...add); return orig ? orig(loc, id, add) : { inserted: add.length, skipped: 0 }; };
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1",
    message: "Nothing right now. You got an email I can send properties to? I'll check back in this Wednesday.",
    deps: { draft: async () => ({ ...DRAFT, intent: "investor_open", confidence: "high", reply: "Sounds good, matt@shepflips.com." }) },
  });
  for (let i = 0; i < 40 && job.status === "running"; i++) await settle();
  assert.equal(job.status, "done", job.error);
  const kinds = rows.filter((e) => e.type === "checkin_requested").map((e) => e.data.kind).sort();
  assert.deepEqual(kinds, ["date", "source"]);
});

test("a contact with an offer in our book is an agent even with no agent tag", async () => {
  _resetJobs();
  const { client } = ghlStubFor([]);
  const store = negotiationStore({ ...NEGOTIATION_OFFER });
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1",
    message: "Hey Matt, just wanted to see if this one might come together. Thanks!",
    // Exercise the offer-book fallback without depending on a live classifier.
    deps: { classify: async () => ({ party: "unknown", confidence: "low" }),
      draft: async () => ({ ...DRAFT, intent: "status_check", confidence: "high", propertyAddress: "12 Elm St", reply: "Still on it." }) },
  });
  for (let i = 0; i < 40 && job.status === "running"; i++) await settle();
  assert.equal(job.status, "done", `${job.error || ""} ${JSON.stringify({ phase: job.phase, party: job.party, partySource: job.partySource })}`);
  assert.equal(job.party, "agent");
  assert.equal(job.partySource, "offer_book");
});

// Hold, then pass (Matt, 2026-10-04). A counter above our number gets our
// number back once, held — never more — and sends itself; the check-ins and
// the pass are counter-hold.js's. Off, it waits for a person as before.
const HOLD_SAVED = (on = true) => ({
  ...SAVED,
  conversationAi: { enabled: true, autoSend: { debounceSec: 0 }, parties: { agent: {
    autoSend: { enabled: true, intents: ["question", "status_check"] }, followUp: { enabled: true },
    counterHold: { enabled: on, checkIns: 2 } } } },
});
const HELD_OFFER = { ...NEGOTIATION_OFFER, status: "countered", sends: [{ ts: new Date(Date.now() - 5 * 86400000).toISOString(), results: { sms: { ok: true } } }] };
const holdRun = async ({ message, draft, on = true, offer = { ...HELD_OFFER } }) => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = negotiationStore(offer);
  const marks = [];
  const statuses = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: HOLD_SAVED(on), store, contactId: "c1", message, sendsEnabled: true,
    deps: {
      draft: async (args) => ({ ...DRAFT, confidence: "high", propertyAddress: "12 Elm St", ...(typeof draft === "function" ? draft(args) : draft) }),
      setOfferStatus: async ({ status }) => { statuses.push(status); return { ok: true, address: offer.address, status }; },
      markCounterHold: async (a) => { marks.push(a); return { ok: true }; },
    },
  });
  await settle();
  return { job, d: await store.getReplyDraft(job.draftId), marks, statuses };
};

test("a counter above our number gets our number once, then we move on", async () => {
  const { job, d, marks } = await holdRun({ message: "Seller says 335 and not a dollar less",
    draft: { intent: "counter", counterAmount: 335000, reply: "Let me run that by my partner and get back to you." } });
  assert.equal(job.status, "done", job.error);
  assert.match(d.reply, /hold at 300,000/, d.reply);
  assert.doesNotMatch(d.reply, /\$/, "no dollar sign: the carrier filters");
  assert.doesNotMatch(d.reply, /partner|get back/);
  assert.equal(d.autoSend.decided, true, `${d.autoSend.reason} | flags: ${(d.flags || []).join(" · ")} | autoSendable ${d.autoSendable} gateClean ${d.gateClean}`);
  assert.equal(d.status, "scheduled");
  assert.deepEqual(marks.map((m) => [m.offerId, m.ours, m.theirs]), [["o1", 300000, 335000]]);
  // Off: the counter waits for a person, exactly as before.
  const off = await holdRun({ on: false, message: "Seller says 335 and not a dollar less",
    draft: { intent: "counter", counterAmount: 335000, reply: "Let me run that by my partner and get back to you." } });
  assert.notEqual(off.d.status, "scheduled");
  assert.equal(off.marks.length, 0);
});

// 184th St SE (2026-10-07): a counter 5% over our number that the seller
// "can't go any less than", against our 1,138,000. Inside the pass line, so the
// bot held our number and the offer sat on "countered" with check-ins still
// to come. A seller who can't come down to our number has passed on it.
test("an agent who says the seller can't go any lower than their counter has passed: we hold our number once and the offer is marked they passed", async () => {
  for (const message of ["Seller needs 335, can't go any less.", "Seller can’t go any lower than 335", "335 is firm"]) {
    const { job, d, marks, statuses } = await holdRun({ message,
      draft: { intent: "counter", counterAmount: 335000, reply: "Let me run that by my partner." } });
    assert.equal(job.status, "done", job.error);
    assert.match(d.reply, /hold at 300,000/, message);
    assert.equal(d.status, "scheduled", message);
    assert.equal(marks.length, 1, `${message}: the hold is still on the record`);
    assert.ok(statuses.includes("passed"), `${message}: ${JSON.stringify(statuses)}`);
    assert.ok(statuses.indexOf("countered") < statuses.indexOf("passed"), "their number is filed first");
  }
  // A plain counter is a negotiation: held, the check-ins follow, not passed.
  const plain = await holdRun({ message: "Seller says 335", draft: { intent: "counter", counterAmount: 335000, reply: "Let me see." } });
  assert.match(plain.d.reply, /hold at 300,000/);
  assert.ok(!plain.statuses.includes("passed"), JSON.stringify(plain.statuses));
  // With the hold off it waits for a person, and nothing is filed dead.
  const off = await holdRun({ on: false, message: "Seller needs 335, can't go any less.", draft: { intent: "counter", counterAmount: 335000, reply: "Let me see." } });
  assert.ok(!off.statuses.includes("passed"), JSON.stringify(off.statuses));
});

// The funnel review (2026-10-15): counters within 5% of our number agreed 13
// times in 25, and past 25% never. A 5% gap got the hold text, then two
// check-ins, then we passed — the kind of gap a phone call closes.
test("a counter within 10% of our number is a call for you, not the hold text, and is never passed", async () => {
  for (const message of ["Seller says 315 and not a dollar less", "Seller needs 315, can't go any less.", "Seller says 315"]) {
    const { job, d, marks, statuses } = await holdRun({ message,
      draft: { intent: "counter", counterAmount: 315000, reply: "Let me run that by my partner and get back to you." } });
    assert.equal(job.status, "done", job.error);
    assert.equal(d.intent, "counter", message);
    assert.notEqual(d.status, "scheduled", `${message}: nothing sends itself`);
    assert.doesNotMatch(d.reply, /hold at/, message);
    assert.equal(marks.length, 0, `${message}: no hold, so no check-ins and no pass after it`);
    assert.deepEqual(d.callCounter, { offerId: "o1", ours: 300000, theirs: 315000, pct: 5 }, message);
    assert.match(d.humanReason, /5% over our \$300,000 — call them/);
    assert.ok(!statuses.includes("passed"), `${message}: ${statuses}`);
    assert.ok(!d.actions.some((x) => x.type === "mark_offer_passed"), message);
  }
});

// 2026-11-09 review: the short line for a second counter that didn't move
// opened "Understood.", a stock opener the voice check holds, so the one
// counter reply the machine sends waited on the Desk and the model was asked
// to rewrite our number in its own words.
test("a second counter that didn't move gets our number again and still sends itself", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const offer = { ...HELD_OFFER, counterHold: { at: new Date(Date.now() - 2 * 86400000).toISOString(), ours: 300000, theirs: 335000 } };
  const store = negotiationStore(offer);
  let calls = 0;
  const { job } = await startReply({
    client, locationId: "LOC", saved: HOLD_SAVED(), store, contactId: "c1", sendsEnabled: true,
    message: "Seller is still at 335",
    deps: {
      draft: async () => { calls++; return { ...DRAFT, intent: "counter", confidence: "high", counterAmount: 335000, propertyAddress: "12 Elm St", reply: "Let me see." }; },
      setOfferStatus: async ({ status }) => ({ ok: true, address: offer.address, status }),
      markCounterHold: async () => ({ ok: true }),
    },
  });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(job.status, "done", job.error);
  assert.match(d.reply, /still at 300,000 on 12 Elm St/, `${d.reply} | ${(d.flags || []).join(" · ")}`);
  assert.doesNotMatch(d.reply, /^(?:Understood|Got it|Perfect|Sounds good)\b/);
  assert.equal(d.status, "scheduled", `${d.autoSend?.reason} | ${(d.flags || []).join(" · ")}`);
  assert.equal(calls, 1, "no second model call to rewrite our number");
});

// Matt, 2026-10-22: "Bot holds our number." Two counters sat 46 hours on
// houses we had already closed — the band could only say "the machine never
// goes above what we sent, your call". The bot says our number again, once.
test("a counter on a house we already passed on gets our number again, once, and nothing reopens", async () => {
  const run = async (message = "Seller still needs 400 to cover the payoff") => {
    _resetJobs();
    const { client } = ghlStubFor(["agent"]);
    const offer = { ...HELD_OFFER, status: "we_passed" };
    const store = negotiationStore(offer);
    const marks = [], statuses = [];
    const { job } = await startReply({
      client, locationId: "LOC", saved: HOLD_SAVED(), store, contactId: "c1", sendsEnabled: true,
      message,
      deps: {
        draft: async () => ({ ...DRAFT, intent: "counter", confidence: "high", counterAmount: 400000, propertyAddress: "12 Elm St",
          reply: "Got it, let me check whether there's any room and get back to you." }),
        setOfferStatus: async ({ status }) => { statuses.push(status); return { ok: true, address: offer.address, status }; },
        markCounterHold: async (a) => { marks.push(a); return { ok: true }; },
      },
    });
    await settle();
    return { job, d: await store.getReplyDraft(job.draftId), marks, statuses };
  };
  const { job, d, marks, statuses } = await run();
  assert.equal(job.status, "done", job.error);
  assert.match(d.reply, /still at 300,000 on 12 Elm St/, d.reply);
  assert.doesNotMatch(d.reply, /\$|check|get back/);
  assert.equal(d.status, "scheduled", `${d.autoSend?.reason} | ${(d.flags || []).join(" · ")}`);
  assert.equal(marks.length, 0, "a closed house gets no hold clock");
  assert.ok(!statuses.some((x) => x !== "we_passed" && x !== "passed"), `nothing reopened: ${statuses}`);
  // A text that also asks about another house is still a person's.
  const other = await run("Seller still needs 400. What would you offer on 40 Oak Ave?");
  assert.notEqual(other.d.status, "scheduled");
  assert.doesNotMatch(other.d.reply, /still at 300,000/);
});

test("'make an offer closer to where they are' with no number is held at ours too", async () => {
  const { d, marks } = await holdRun({ message: "If you would like to make an offer closer to where they are at, that may get them to move on it.",
    draft: { intent: "counter", counterAmount: 0, reply: "What number would get them to move?" } });
  assert.match(d.reply, /hold at 300,000/);
  assert.equal(d.status, "scheduled");
  assert.equal(marks.length, 1);
});

test("no hold after a call, none by a channel that doesn't send itself, and 'can you improve your offer?' stays a counter", async () => {
  // A counter read off a call transcript: Matt was just on the phone.
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const offer = { ...HELD_OFFER };
  const store = negotiationStore(offer);
  const marks = [];
  const { job } = await startReply({ client, locationId: "LOC", saved: HOLD_SAVED(), store, contactId: "c1", sendsEnabled: true, inboundKind: "call",
    message: "THEM: seller says 315 and not a dollar less\nUS: we can't go higher than 300", call: { messageId: "m1", direction: "outbound", at: new Date().toISOString(), durationSec: 200, dedupeKey: "call:m1" },
    deps: { draft: async () => ({ ...DRAFT, intent: "counter", counterAmount: 315000, propertyAddress: "12 Elm St", reply: "Thanks for the call." }), markCounterHold: async (a) => { marks.push(a); return { ok: true }; } } });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(marks.length, 0);
  assert.doesNotMatch((await store.getReplyDraft(job.draftId)).reply, /hold at/);
  // "Can you improve your offer?" asks us to come up: a hold, not a status reply.
  const up = await holdRun({ message: "Can you improve your offer?", draft: { intent: "counter", counterAmount: 0, reply: "Let me see what we can do." } });
  assert.equal(up.d.intent, "counter");
  assert.match(up.d.reply, /hold at 300,000/);
  // No number and no "I'll ask": still a counter, waiting for you.
  const plain = await holdRun({ message: "The seller isn't thrilled.", draft: { intent: "counter", counterAmount: 0, reply: "Understood." } });
  assert.equal(plain.d.intent, "counter");
});

test("a counter with no number that asks nothing of us is answered like a status reply", async () => {
  const { d, marks } = await holdRun({ message: "I could ask, and see what is the discount price they might be willing to sell right now",
    draft: { intent: "counter", counterAmount: 0, reply: "That'd be great, appreciate you asking. Bring back whatever they'd consider." } });
  assert.equal(d.intent, "status_check");
  assert.equal(d.status, "scheduled", (d.flags || []).join(" · "));
  assert.equal(marks.length, 0, "not a hold");
});

test("a counter within 10% of what we'd pay stays a counter for the band or a person", async () => {
  const { d, statuses } = await counterAt(380000);
  assert.equal(d.intent, "counter");
  assert.ok(!statuses.includes("passed"));
});

test("a turnkey answer to 'project or turnkey?' is Tier 2, not a deal — no Tier 1, no underwrite", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const uw = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1",
    message: "This one is pretty turnkey with tenants in place.",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "deal_available", confidence: "high", propertyAddress: "13348 32nd Ave S, Tukwila, WA 98168",
        reply: "Makes sense, that one's not for us then. Anything else sitting that needs work?" }),
      startUnderwrite: async (args) => { uw.push(args); return { job: { id: "uw-1" } }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.intent, "investor_open");
  assert.ok(!d.actions.some((a) => (a.tags || []).includes("tier-1")), `no Tier 1: ${d.actions.map((a) => a.type)}`);
  assert.equal(uw.length, 0, "a renovated house is never sent to underwriting");
});

/* ---------- number first: a showing offer gets a number before a time ---------- */

import { isShowingOffer } from "./reply-agent.js";

const VELIA = "Hi Matt, the triplex is in excellent condition. The kitchens and bathrooms have been remodeled, and the units feature stainless-steel appliances. It is currently offered with good tenants in place, making it an attractive opportunity for a long-term rental investment. If you are interested in occupying one of the units, we can review the existing leases and available options. I'd be happy to arrange a private tour. Would you like to see it?";

test("isShowingOffer hears a tour, a showing, or 'would you like to see it'", () => {
  assert.equal(isShowingOffer(VELIA), true);
  assert.equal(isShowingOffer("happy to show you the house tomorrow"), true);
  assert.equal(isShowingOffer("can do a walk-through Thursday"), true);
  assert.equal(isShowingOffer("It's a project, needs a new roof"), false);
  assert.equal(isShowingOffer("I see it as a flip"), false);
});

test("'feel free to make an appointment to see it' is a showing offer, and a call or the photos are not", () => {
  assert.equal(isShowingOffer("Feel free to make an appointment to see it."), true);
  assert.equal(isShowingOffer("You can schedule a time to view it"), true);
  assert.equal(isShowingOffer("It's vacant and on a lockbox, go take a look at it anytime"), true);
  assert.equal(isShowingOffer("Let me know when you want to get in there"), true);
  assert.equal(isShowingOffer("give me a call tomorrow"), false);
  assert.equal(isShowingOffer("can we set up a time to talk?"), false);
  assert.equal(isShowingOffer("take a look at the photos on the listing"), false);
});

test("an invitation to make an appointment on a project we haven't priced gets 'numbers first', not a blank row", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const uw = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: PRICING_ON, store, contactId: "c1", sendsEnabled: true,
    message: "Feel free to make an appointment to see it.",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "scheduling", confidence: "high", needsHuman: true, propertyAddress: "450 Overlake Dr E, Medina, WA 98039",
        reply: "Thanks, what work does it need?" }),
      startUnderwrite: async (args) => { uw.push(args); return { job: { id: "uw-10" } }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.intent, "deal_available");
  assert.match(d.reply, /Before we set up a time, let me run the numbers on 450 Overlake Dr E/);
  assert.equal(uw.length, 1, "the desktop underwrite starts");
  assert.equal(d.autoSend.decided, true, `it sends itself: ${d.autoSend.reason}`);
});

// Draft only (Matt, 2026-10-16): he prices it, so a showing is his to book.
// "Let me run the numbers first" put off 42 walkthroughs in the review.
// Matt, 2026-11-04: "Just say that we'd like to first underwrite from our desktop, based on comps
// and pictures, float a number, and see if it's even worth continuing the conversation."
test("an invitation to see a house we haven't priced gets the desk-first reply, not a hold, and the draft is still made", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const uw = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: { ...STARTER_SAVED, autoUnderwriteMode: "draft" }, store, contactId: "c1", sendsEnabled: true,
    message: "Feel free to make an appointment to see it.",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "scheduling", confidence: "high", needsHuman: true, propertyAddress: "450 Overlake Dr E, Medina, WA 98039",
        reply: "Thanks, what work does it need?" }),
      startUnderwrite: async (args) => { uw.push(args); return { job: { id: "uw-11" } }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  // 2026-11-09 (the voice audit): no "Appreciate that." opener.
  assert.match(d.reply, /^We like to underwrite from the desk first, off the comps and the photos, so let me get you a number on 450 Overlake Dr E/);
  assert.match(d.reply, /worth going further before anyone sets a time\.$/);
  assert.equal(d.needsHuman, false);
  assert.equal(d.deskFirst, "unpriced");
  assert.equal(d.showingOffered, undefined, "not held for Matt");
  assert.ok(!d.flags.some((f) => /offered a showing/.test(f)), d.flags.join(" · "));
  assert.equal(d.intent, "deal_available");
  assert.equal(d.autoSend.decided, true, `it sends itself: ${d.autoSend.reason}`);
  assert.equal(uw.length, 1, "the draft is made so the house is ready to price");
});

test("an invitation to see a house we priced asks whether our number is in the realm first", async () => {
  const { deskFirstReply } = await import("./reply-agent.js");
  const r = deskFirstReply({ street: "450 Overlake Dr E", priced: true });
  // 2026-11-09 (the voice audit): one agent got the old line word for word
  // twice in four days. Shorter, Matt's own words, one question.
  assert.equal(r, "I run the numbers off comps and photos before I walk anything. Is the number I sent on 450 Overlake Dr E in the realm for the seller?");
  assert.doesNotMatch(r, /\$|\d{3},\d{3}|\bk\b/, "no figure in it: the number is the offer's");
  assert.ok(r.length <= 300);
});

// Matt, 2026-10-05: an agent who says the house needs nothing has told us
// it isn't a fit; the underwrite only spends credits. Velia's remodeled
// triplex (9/14) used to run anyway — now it gets the pass. 2026-10-15
// (agents work for us): an agent opening the door is Matt's to answer, so the
// pass is drafted and waits for him, on Today; it never sends itself.
test("a showing offer on a remodeled house we haven't priced drafts the pass for you, with no underwrite, and doesn't send it", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const uw = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: VELIA,
    deps: {
      draft: async () => ({ ...DRAFT, intent: "scheduling", confidence: "high", needsHuman: true, propertyAddress: "4207 S Bateman St, Seattle, WA 98118",
        reply: "Thanks Velia, let me check my calendar and get back to you." }),
      startUnderwrite: async (args) => { uw.push(args); return { job: { id: "uw-9" } }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.intent, "investor_open", "remodeled with tenants is still Tier 2");
  assert.match(d.reply, /need real work/, "the pass is the draft");
  assert.equal(d.showingOffered?.address, "4207 S Bateman St, Seattle, WA 98118");
  assert.ok(d.flags.some((f) => /they offered a showing on 4207 S Bateman St — yours to book, call or pass/.test(f)), d.flags.join(" · "));
  assert.notEqual(d.status, "scheduled", "it waits for you");
  assert.equal(uw.length, 0, `no underwrite: ${JSON.stringify(d.actions.map((a) => [a.type, a.status, a.detail]))}`);
  const ev = (await store.listContactEvents("LOC", "c1")).find((e) => e.type === "showing_offered");
  assert.equal(ev?.address, "4207 S Bateman St, Seattle, WA 98118", "on their timeline");
});

test("a showing offer on a house they already told us is turnkey still gets the pass line", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  store.events.set("LOC|c1", [{ type: "property_details", at: new Date(Date.now() - 86400000).toISOString(), address: "4207 S Bateman St, Seattle, WA 98118", data: { workNeeded: "none, fully remodeled" } }]);
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: VELIA,
    deps: {
      draft: async () => ({ ...DRAFT, intent: "scheduling", confidence: "high", needsHuman: true, propertyAddress: "4207 S Bateman St, Seattle, WA 98118",
        reply: "Thanks, let me check my calendar and get back to you." }),
      startUnderwrite: async () => ({ job: { id: "uw-9" } }),
    },
  });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.match(d.reply, /need real work/);
  assert.equal(d.showingOffered, undefined, "not held: they told us before");
});

test("a showing offer on a house we already sent an offer on is left alone", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  store.listOffers = async () => [{ id: "o9", contactId: "c1", address: "4207 S Bateman St, Seattle, WA 98118", status: "sent", createdAt: new Date().toISOString() }];
  const uw = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1",
    message: "Would you like to see it tomorrow?",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "scheduling", confidence: "high", needsHuman: true, propertyAddress: "4207 S Bateman St, Seattle, WA 98118",
        reply: "Let me check and get back to you." }),
      startUnderwrite: async (args) => { uw.push(args); return { job: { id: "uw-9" } }; },
    },
  });
  await settle();
  assert.equal(uw.length, 0);
  // 2026-10-15: the showing on a house we're working is Matt's to book.
  const d = await store.getReplyDraft(job.draftId);
  assert.notEqual(d.status, "scheduled", "nothing sends itself");
  assert.equal(d.autoSend.decided, false);
});

test("an agent already on Tier 1 who brings a different house leaves Tier 1 first, so it runs again", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent", "tier-1"]);
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1",
    message: "3611 I St NE #235, Auburn, WA 98002",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "new_property", confidence: "high", propertyAddress: "3611 I St NE #235, Auburn, WA 98002",
        reply: "I'll run it by underwriting today. What kind of shape is it in?" }),
      startUnderwrite: async () => ({ job: { id: "uw-2" } }),
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  const types = d.actions.map((a) => `${a.type}:${(a.tags || []).join(",")}`);
  const removeAt = types.indexOf("remove_tags:tier-1");
  const addAt = types.indexOf("add_tags:tier-1");
  assert.ok(removeAt >= 0, `tier-1 comes off first: ${types}`);
  assert.ok(addAt > removeAt, `then goes back on: ${types}`);
});

/* ---------- a held underwrite re-runs when they tell us more ---------- */

// Kelby Schweitzer, 2026-09-14: 5016 7th Ave NE held on thin comps; he then
// gave the scope and a 1.6–1.8M value, and every later run stood down on
// "already have a held draft". New information re-runs it, replacing the draft.
const heldDraftStore = ({ heldMinutesAgo = 120, eventsAfterHold = true } = {}) => {
  const store = fakeStore();
  const heldAt = new Date(Date.now() - heldMinutesAgo * 60000).toISOString();
  store.listOffers = async () => [{ id: "held-1", address: "5016 7th Ave NE, Seattle, WA 98105", status: "draft", createdAt: heldAt,
    autoUnderwrite: { held: ["only 5 priced comps"] } }];
  if (!eventsAfterHold) {
    const prior = store.listContactEvents.bind(store);
    store.listContactEvents = async (...args) => (await prior(...args)).filter((e) => (Date.parse(e.at) || 0) <= Date.parse(heldAt));
  }
  return store;
};

test("new details after a held underwrite run it again, replacing the held draft", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent", "tier-1"]);
  const store = heldDraftStore();
  const uw = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: PRICING_ON, store, contactId: "c1",
    message: "Closer to 1.6-1.8. Depends if you tore the garage down",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "deal_available", confidence: "high", propertyAddress: "5016 7th Ave NE, Seattle, WA 98105",
        reply: "Let me run this by underwriting today.", agentArv: 1700000, agentTakeNote: "1.6-1.8" }),
      startUnderwrite: async (args) => { uw.push(args); return { job: { id: "uw-9" } }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(uw.length, 1, "the held underwrite runs again");
  assert.equal(uw[0].replaceOfferId, "held-1", "and replaces the held draft");
});

test("with nothing new since it held, the underwrite still stands down behind the held draft", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent", "tier-1"]);
  const store = heldDraftStore({ eventsAfterHold: false });
  const uw = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1",
    message: "any update on 5016 7th Ave NE?",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "deal_available", confidence: "high", propertyAddress: "5016 7th Ave NE, Seattle, WA 98105", reply: "Working on it." }),
      startUnderwrite: async (args) => { uw.push(args); return { job: { id: "uw-10" } }; },
    },
  });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(uw.length, 0);
  assert.match(String(d.actions.find((a) => a.type === "start_underwrite")?.detail || ""), /already have a held draft/);
});

test("an agent not yet on Tier 1 is simply added — nothing to leave", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1",
    message: "3611 I St NE #235, Auburn, WA 98002",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "new_property", confidence: "high", propertyAddress: "3611 I St NE #235, Auburn, WA 98002", reply: "Running it today." }),
      startUnderwrite: async () => ({ job: { id: "uw-3" } }),
    },
  });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.ok(!d.actions.some((a) => a.type === "remove_tags" && (a.tags || []).includes("tier-1")));
});

/* ---------- address → underwrite → offer → back into the conversation ---------- */

import { knownOfferFor } from "./reply-agent.js";

test("a house counts as known while its offer is recent or its held draft is fresh", () => {
  const now = Date.parse("2026-09-12T18:00:00Z");
  const day = 86400000;
  const rows = [
    { address: "12 Elm St, Seattle, WA", status: "sent", createdAt: new Date(now - 10 * day).toISOString() },
    { address: "7 Pine Ave, Tacoma, WA", status: "draft", updatedAt: new Date(now - 9 * day).toISOString() },
    { address: "3 Oak Rd, Kent, WA", status: "passed", createdAt: new Date(now - 90 * day).toISOString() },
  ];
  assert.equal(knownOfferFor(rows, "12 Elm St, Seattle, WA", now)?.status, "sent");
  assert.equal(knownOfferFor(rows, "7 Pine Ave, Tacoma, WA", now), null, "a held draft nobody touched for 9 days gets fresh numbers");
  assert.equal(knownOfferFor(rows, "3 Oak Rd, Kent, WA", now), null, "a months-old dead offer gets fresh numbers");
  assert.equal(knownOfferFor(rows, "", now), null);
});

// 2026-10-22 audit: a house the agent named again a week on became a second
// skeleton for Matt to price; and a spelling change made a third.
test("a draft waiting on Matt's number stays known for 60 days, under any spelling", () => {
  const now = Date.parse("2026-10-22T18:00:00Z");
  const day = 86400000;
  const rows = [{ address: "12 SE Oak-Hill Lp, Shelton, WA 98584", status: "draft", createdAt: new Date(now - 20 * day).toISOString(),
    autoUnderwrite: { held: ["ready for your comps — the app made a skeleton from the address, nothing looked up"] } }];
  assert.ok(knownOfferFor(rows, "12 SE Oak-Hill Lp, Shelton, WA 98584", now), "twenty days on, still in hand");
  assert.ok(knownOfferFor(rows, "12 se oak hill loop Shelton", now), "another spelling of it");
  assert.equal(knownOfferFor(rows, "14 SE Oak-Hill Lp, Shelton, WA 98584", now), null, "the house next door is another house");
});

// 2026-11-09: "held for our team's review" taught the bot a team we don't have; it's "a second look on our side".
test("the offer book says a held draft is getting a second look, and a sent offer shows no expiry", () => {
  const now = Date.now();
  const book = summarizeOffers([
    { address: "7 Pine Ave", status: "draft", createdAt: new Date(now).toISOString(), autoUnderwrite: { held: ["fewer than 3 comps"] } },
    { address: "12 Elm St", status: "sent", cashAmount: 410000, createdAt: new Date(now - 1000).toISOString(),
      sends: [{ ts: new Date(now - 1000).toISOString(), channels: ["sms"], results: { sms: { ok: true } } }], expiresAt: new Date(now + 5 * 86400000).toISOString() },
  ], { now });
  assert.match(book.text, /7 Pine Ave: numbers held for a second look on our side/);
  assert.doesNotMatch(book.text, /team/);
  assert.match(book.text, /12 Elm St: our cash offer \$410,000/);
  assert.doesNotMatch(book.text, /expires/);
  assert.ok(book.amounts.includes(410000));
});

test("'let me run it by underwriting' is held when the underwrite didn't start", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "yeah 12 Elm St needs a full reno",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "deal_available", reply: "Got it, let me run this by my underwriting team today.", propertyAddress: "12 Elm St" }),
      startUnderwrite: async () => ({ skipped: "daily cap reached (25/25)" }),
    },
  });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.status, "draft");
  assert.match(d.autoSend.reason, /underwrite didn't start: daily cap reached/);
});

test("an address we already have an offer on doesn't start a second underwrite", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  store.listOffers = async () => [{ id: "o9", address: "12 Elm St", status: "sent", cashAmount: 410000, createdAt: new Date().toISOString() }];
  let started = 0;
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "12 Elm St is still available",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "deal_available", reply: "Good to hear. You have our offer on it.", propertyAddress: "12 Elm St" }),
      startUnderwrite: async () => { started++; return { job: { id: "uw1" } }; },
    },
  });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(started, 0);
  const uw = d.actions.find((a) => a.type === "start_underwrite");
  assert.equal(uw?.status, "skipped");
  assert.match(uw.detail, /already have an offer on 12 Elm St/);
});

test("a named address with no offer behind it starts the underwrite even when the field already held it", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  let started = 0;
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "any update on 12 Elm St?",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "status_check", reply: "Still working on it.", propertyAddress: "12 Elm St" }),
      startUnderwrite: async () => { started++; return { job: { id: "uw1" } }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(started, 1);
});

/* ---------- the underwritten number, given roughly when they ask ---------- */

test("a rough version of our number is ours too — rounded to the thousand or down, never up", () => {
  const book = summarizeOffers([{ address: "12 Elm St", status: "new", cashAmount: 447300, createdAt: new Date().toISOString() }]);
  for (const n of [447300, 447000, 445000, 440000, 425000]) assert.ok(book.amounts.includes(n), `${n} should be allowed`);
  assert.ok(!book.amounts.includes(450000), "450 is a rounding UP past 447,300 — that's a raise, not a rough figure");
  const up = summarizeOffers([{ address: "12 Elm St", status: "new", cashAmount: 450800, createdAt: new Date().toISOString() }]);
  assert.ok(up.amounts.includes(450000));

  const r = evaluateReplyGates({
    draft: { ...DRAFT, intent: "question", reply: "Based on our analysis we can likely do around 445k. Would that work for the seller?" },
    allowedAmounts: book.amounts, inboundMessage: "what can you guys do on it?",
  });
  assert.ok(!r.flags.some((f) => /not in the offer book/.test(f)), JSON.stringify(r.flags));
  const bad = evaluateReplyGates({
    draft: { ...DRAFT, intent: "question", reply: "We can likely do around 460k." },
    allowedAmounts: book.amounts, inboundMessage: "what can you guys do on it?",
  });
  assert.ok(bad.flags.some((f) => /not in the offer book/.test(f)), "a number above ours is still caught");
});

/* ---------- a confident underwrite leads with the number ---------- */

import { numberConfidence, leadsWithNumber, chooseProactiveKind } from "./reply-agent.js";

test("confidence comes from the underwrite's own record", () => {
  assert.equal(numberConfidence({ job: { held: [], compsUsed: [1, 2, 3, 4] } }), "high");
  assert.equal(numberConfidence({ job: { held: [], compsUsed: [1, 2, 3] } }), "medium");
  assert.equal(numberConfidence({ job: { held: ["fewer than 3 comps"], compsUsed: [1] } }), "low");
  assert.equal(numberConfidence({ offer: { autoUnderwrite: { passed: true, compsUsedCount: 5 } } }), "high");
  assert.equal(numberConfidence({ offer: { autoUnderwrite: { passed: false } } }), "low");
  assert.equal(numberConfidence({ offer: { autoUnderwrite: { passed: false, publishedAt: "2026-09-12" } } }), "high", "a person published the held draft");
  assert.equal(numberConfidence({ offer: { cashAmount: 1 } }), null, "a hand-built offer isn't scored");

  const config = conversationConfig(STARTER_SAVED);
  const confident = { cashAmount: 410000, autoUnderwrite: { passed: true, compsUsedCount: 4 } };
  assert.equal(leadsWithNumber({ offer: confident, config }), true);
  assert.equal(leadsWithNumber({ offer: { ...confident, autoUnderwrite: { passed: false } }, config }), false);
  assert.equal(leadsWithNumber({ offer: { ...confident, cashAmount: 0 }, config }), false);
  const off = { ...config, parties: { ...config.parties, agent: { ...config.parties.agent, realmCheck: { enabled: true, leadWhenConfident: false } } } };
  assert.equal(leadsWithNumber({ offer: confident, config: off }), false, "the operator can keep 'their read first'");
  assert.equal(chooseProactiveKind({ events: [], address: "12 Elm St", leadWithNumber: true }), "realm_check");
});

test("a confident underwrite floats our number without waiting for their read, in plain words", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const offer = { ...LANDED, cashAmount: 447300, autoUnderwrite: { passed: true, compsUsedCount: 5 } };
  store.listOffers = async () => [offer];
  let seen;
  const { job, skipped } = await startProactive({
    client, locationId: "LOC", saved: PRICING_ON, store, contactId: "c1", kind: "realm_check", offer, sendsEnabled: true,
    deps: { draft: async (args) => { seen = args; return { ...DRAFT, intent: "realm_check", reply: "Based on our analysis we can likely do around 445ish on 12 Elm St. Would that work for the seller?", summary: "Floats 445k." }; } },
  });
  assert.ok(job, `started (skipped: ${skipped})`);
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(seen.outbound.confident, true);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.autoSendable, true, d.flags.join(" · "));
});

test("'I'll run it by them and get back to you' is thanked on its own and a check-in is booked; an unsure other still waits", async () => {
  const { takingItToSeller } = await import("./shared/follow-up.js");
  const JULIE = "I will run it by them however they are in no hurry. They own another home in Suncadia, he is a commercial builder and is very market savvy and based in the most current sales in that area not sure what they will say. I will share with them and get back with you. Thank you";
  assert.ok(takingItToSeller(JULIE, Date.parse("2026-09-15T19:00:00Z")));
  assert.ok(takingItToSeller("Let me present it to my sellers", Date.now()));
  assert.equal(takingItToSeller("It's Matt, I buy homes that need work around Renton.", Date.now()), null);
  assert.equal(takingItToSeller("The seller wants 950", Date.now()), null);

  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const rows = [];
  const sends = [];
  const orig = store.appendContactEvents?.bind(store);
  store.getContactProfile ??= async () => null;
  store.upsertContactProfile ??= async () => ({});
  store.appendContactEvents = async (loc, id, add) => { rows.push(...add); return orig ? orig(loc, id, add) : { inserted: add.length, skipped: 0 }; };
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: JULIE,
    deps: { draft: async () => ({ ...DRAFT, intent: "other", confidence: "medium", needsHuman: false,
      reply: "Sounds good, no rush on our end. Let me know what they think.", summary: "Julie will present our number to the sellers." }),
      sendOfferDocs: async (args) => { sends.push(args); return { ok: true, address: "1833 297th Way SE", channels: args.channels }; } },
  });
  for (let i = 0; i < 40 && job.status === "running"; i++) await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.intent, "status_check");
  const req = rows.find((r) => r.type === "checkin_requested");
  assert.ok(req, "a check-in is booked in case they don't come back");
  assert.ok(Date.parse(req.data.dueAt) > Date.now());
  assert.equal(sends.length, 1, "the written offer goes to them");
  assert.deepEqual(sends[0].channels, ["sms", "email"]);
  assert.ok(!(d.flags || []).some((f) => /offer didn't go/.test(f)));
  assert.match(d.reply, /I sent the letter of intent/);
  assert.doesNotMatch(d.reply, /by text and email/);
});

test("our own offer text in the thread is the app, not a person taking over", async () => {
  const at = new Date(Date.now() - 2 * 60000).toISOString().slice(0, 16).replace("T", " ");
  const transcript = `[${at}] THEM sms: I will run it by them\n[${at}] US sms: Hi Julie, here's our written cash offer on 1833 297th Way SE, Fall City, WA 98024 — $1,959,250, as-is (attached).`;
  const store = { async listReplyDrafts() { return []; } };
  assert.equal(await humanHasThread({ store, locationId: "LOC", contactId: "c1", transcript, minutes: 30 }), null);
  const typed = transcript.replace(/Hi Julie, here's our written cash offer on/, "Hey Julie, I'll call you in a bit about");
  assert.ok(await humanHasThread({ store, locationId: "LOC", contactId: "c1", transcript: typed, minutes: 30 }), "a hand-typed text still counts");
});

test("a failed offer send on 'taking it to the seller' doesn't hold the thanks", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  store.getContactProfile ??= async () => null;
  store.upsertContactProfile ??= async () => ({});
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: "Thanks, I'll present it to my sellers and get back to you.",
    deps: { draft: async () => ({ ...DRAFT, intent: "status_check", confidence: "high", needsHuman: false, reply: "Sounds good, let me know what they think." }),
      sendOfferDocs: async () => ({ ok: false, reason: "no open offer to send" }) },
  });
  for (let i = 0; i < 40 && job.status === "running"; i++) await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.ok(!(d.flags || []).some((f) => /offer didn't go out/.test(f)), JSON.stringify(d.flags));
  assert.equal(d.reply, "Let me know what they think.", "no claim the offer went when it didn't");
});

test("a book number said the way people text it ('1.144M' for 1,144,500) is not made up; a looser one still is", async () => {
  const { roundsFromBook, evaluateReplyGates } = await import("./reply-agent.js");
  const book = new Set([1144500]);
  assert.equal(roundsFromBook(1144000, book), true);
  assert.equal(roundsFromBook(1145000, book), true);
  assert.equal(roundsFromBook(1100000, book), false, "1.1M is 44k off");
  assert.equal(roundsFromBook(380000, new Set([375500])), false);
  const draft = { intent: "realm_check", confidence: "high", reply: "Ran the numbers on Sahalee. Based on our analysis we can likely do around 1.144M as-is, cash, 10 to 14 day close. Is that in the realm for the seller?" };
  const ok = evaluateReplyGates({ draft, allowedAmounts: [1144500] });
  assert.ok(!ok.flags.some((f) => /not in the offer book/.test(f)), JSON.stringify(ok.flags));
  const loose = evaluateReplyGates({ draft: { ...draft, reply: "We can likely do around 1.1M as-is." }, allowedAmounts: [1144500] });
  assert.ok(loose.flags.some((f) => /not in the offer book/.test(f)));
});

test("an agent who asked to be taken off our list a month ago was drafted a check-in by the ladder", async () => {
  _resetJobs();
  const base = ghlStubFor(["agent"]).client;
  const client = { ...base, call: async (path, opts = {}) => {
    if (path.startsWith("/conversations/search")) return { conversations: [{ id: "cv1" }] };
    if (path.startsWith("/conversations/cv1/messages")) return { messages: { messages: [
      { id: "m1", direction: "outbound", messageType: "TYPE_SMS", body: "Any fixers coming up?", dateAdded: new Date(Date.now() - 31 * 86400000).toISOString() },
      { id: "m2", direction: "inbound", messageType: "TYPE_SMS", body: "Please take me off your list", dateAdded: new Date(Date.now() - 31 * 86400000 + 60000).toISOString() },
      { id: "m3", direction: "outbound", messageType: "TYPE_SMS", body: "Done, sorry to bother you.", dateAdded: new Date(Date.now() - 31 * 86400000 + 120000).toISOString() },
    ] } };
    return base.call(path, opts);
  } };
  let drafted = false;
  const LADDERS_ON = structuredClone(STARTER_SAVED);
  LADDERS_ON.conversationAi.parties.agent.followUp = { ...(LADDERS_ON.conversationAi.parties.agent.followUp || {}), enabled: true,
    ladders: { ...(LADDERS_ON.conversationAi.parties.agent.followUp?.ladders || {}), passed_checkin: { enabled: true, steps: [10, 20] } } };
  const { job } = await startProactive({
    client, locationId: "LOC", saved: LADDERS_ON, store: fakeStore(), contactId: "c1", kind: "passed_checkin", offer: { ...LANDED, status: "passed" }, sendsEnabled: true,
    deps: { draft: async () => { drafted = true; return { ...DRAFT, intent: "passed_checkin", reply: "Still out there?" }; } },
  });
  await settle();
  assert.equal(job.status, "held");
  assert.match(job.heldReason, /asked to be left alone .* nothing is drafted/);
  assert.equal(drafted, false, "stood down before the model was called");
  assert.equal(job.draftId ?? null, null);
});

test("an answer to our first text that fits no intent keeps the thread going instead of sitting", async () => {
  const withThread = (base, outboundBody) => ({
    ...base,
    call: async (path, opts = {}) => {
      if (path.startsWith("/conversations/search")) return { conversations: [{ id: "cv1" }] };
      if (path.startsWith("/conversations/cv1/messages")) return { messages: { messages: [
        { id: "m1", direction: "outbound", messageType: "TYPE_SMS", body: outboundBody, dateAdded: new Date(Date.now() - 3600000).toISOString() },
      ] } };
      return base.call(path, opts);
    },
  });
  const run = async (outboundBody, over = {}) => {
    _resetJobs();
    const { client } = ghlStubFor(["agent"]);
    const store = fakeStore();
    const { job } = await startReply({
      client: withThread(client, outboundBody), locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: "Its for sale",
      deps: { draft: async () => ({ ...DRAFT, intent: "other", confidence: "medium", needsHuman: false,
        reply: "Good to know it's still available. What kind of shape is it in, does it need much work?", ...over }) },
    });
    for (let i = 0; i < 40 && job.status === "running"; i++) await settle();
    return store.getReplyDraft(job.draftId);
  };
  const OPEN = "Hi Steven, came across your listing for 13412 Se 59th St. I'm local here in Seattle and buy places to fix up King and Pierce counties mostly. Is this one a bit of a project, or pretty turnkey?";
  const d = await run(OPEN);
  assert.equal(d.intent, "question");
  assert.ok(!(d.flags || []).some((f) => /person's call/.test(f)), JSON.stringify(d.flags));
  assert.equal((await run("Hey, following up on the offer we sent.")).intent, "other", "not an answer to our first text: still a person's call");
  assert.equal((await run(OPEN, { reply: "We could do around 400k on it." })).intent, "other", "a reply that names a number still waits");
});

/* ---------- a counter typed short, and a thread nobody answered ---------- */

test("counterDollars reads the seller's number the way an agent types it", async () => {
  const { counterDollars } = await import("./reply-agent.js");
  const ours = 456250;

  // Thomas Rinow, 2026-09-15, on our $456,250 offer — the number we had just
  // asked him for. The model echoed the digits; the message has no "$" and no
  // "k", so moneyIn read nothing at all.
  const said = "That are willing to go to 670";
  assert.equal(counterDollars(670, { message: said, reference: ours }), 670000);
  assert.equal(counterDollars(0, { message: said, reference: ours }), 670000, "and it stands in for a model that read none");

  // A figure written in full is already money and is left alone.
  assert.equal(counterDollars(700000, { message: "Their lowest at this time is $700k.", reference: ours }), 700000);
  assert.equal(counterDollars(670000, { message: "at $670,000", reference: ours }), 670000);

  // Days, times and door codes are not prices: nothing plausible, nothing read.
  assert.equal(counterDollars(0, { message: "your 12 day inspection contingency is a killer", reference: ours }), 0);
  assert.equal(counterDollars(0, { message: "call me at 5", reference: ours }), 0);
  assert.equal(counterDollars(0, { message: "lockbox is 1421, go anytime", reference: ours }), 0);

  // Out of the house-price band around our own number, so not our counter.
  assert.equal(counterDollars(0, { message: "she'd take 60", reference: ours }), 0);
  // No offer to measure against: nothing is scaled on a guess.
  assert.equal(counterDollars(670, { message: said, reference: 0 }), 670);
});

test("a shorthand counter over our number gets an answer instead of silence", async () => {
  // The whole failure this fixes: read as $670, their number was UNDER ours,
  // the band failed on "at or under our own number", the draft was held, and
  // Thomas Rinow heard nothing back at all.
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = negotiationStore(NEGOTIATION_OFFER);
  const { job } = await startReply({
    client, locationId: "LOC", saved: bandSaved(), store, contactId: "c1", sendsEnabled: true,
    message: "That are willing to go to 670",
    deps: { draft: async () => ({ ...DRAFT, intent: "counter", confidence: "high", needsHuman: false,
      counterAmount: 670, reply: "Let me run that by my partner.", propertyAddress: "12 Elm St" }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.counterAmount, 670000, "670 on a 300k offer is 670,000");
  assert.equal(d.intent, "rejection", "well past the most we'd pay — filed as their pass, with the door left open");
  assert.match(d.reply, /too far apart on this one, so I'll pass/);
  assert.equal(d.status, "scheduled", d.autoSend?.reason);
});

test("a shorthand counter they can deliver is still read as their number — and this far past the most we'd pay it's a pass, not a round", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = negotiationStore(NEGOTIATION_OFFER);
  const { job } = await startReply({
    client, locationId: "LOC", saved: bandSaved(), store, contactId: "c1", sendsEnabled: true,
    message: "I could probably get them to 670 on 12 Elm",
    deps: { draft: async () => ({ ...DRAFT, intent: "counter", confidence: "high", needsHuman: false,
      counterAmount: 0, reply: "Let me run that by my partner.", propertyAddress: "12 Elm St" }) },
  });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.counterAmount, 670000, "the model read no number; the message still had one");
  assert.equal(d.intent, "rejection", "Matt, 2026-09-16: quicker to pass when the floor is out of reach — 670 against a 360 ceiling is not a gap to work");
  assert.match(d.reply, /too far apart on this one, so I'll pass/);
});

test("a shorthand counter inside the ceiling still passes 'their own words'", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = negotiationStore(NEGOTIATION_OFFER);
  const order = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: bandSaved(), store, contactId: "c1", sendsEnabled: true,
    message: "She'd go to 350 on 12 Elm",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "counter", confidence: "high", needsHuman: false,
        counterAmount: 350, reply: "Let me look at that.", propertyAddress: "12 Elm St" }),
      reviseOfferToCounter: async ({ amount }) => { order.push(["revise", amount]); return { ok: true, address: "12 Elm St", amount }; },
      sendOfferDocs: async ({ afterCounter }) => { order.push(["send", afterCounter]); return { ok: true, address: "12 Elm St", channels: ["sms"] }; },
    },
  });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  const words = (d.exception?.checks || []).find((c) => c.name === "their_own_words");
  assert.equal(words?.ok, true, JSON.stringify(d.exception?.checks));
  assert.equal(d.exception?.passed, false, "and still waits: 350k is above the 300k we sent");
  assert.deepEqual(order, []);
});

test("when nothing goes out, the thread gets a clock and a note", async () => {
  _resetJobs();
  const { client, notes } = ghlStubFor(["agent"]);
  const store = negotiationStore(NEGOTIATION_OFFER);
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "The seller wants to see proof of funds before we go further.",
    deps: { draft: async () => ({ ...DRAFT, intent: "proof_of_funds", confidence: "high", needsHuman: true,
      humanReason: "they want proof of funds", reply: "Let me get that over to you today.", propertyAddress: "12 Elm St" }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.notEqual(d.status, "scheduled", "the premise: this one waits on a person");

  const events = await store.listContactEvents("LOC", "c1", { types: ["checkin_requested"] });
  assert.equal(events.length, 1, JSON.stringify(events));
  assert.equal(events[0].data.kind, "unanswered");
  assert.ok(Date.parse(events[0].data.dueAt) > Date.now(), "the check-in is ahead of us, not behind");
  assert.ok(notes.some((n) => /Nothing went out/.test(n)), notes.join(" | "));
});

test("an opt-out is never put on the check-in clock", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = negotiationStore(NEGOTIATION_OFFER);
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "Take me off your list.",
    deps: { draft: async () => ({ ...DRAFT, intent: "opt_out", confidence: "high", needsHuman: false, reply: "" }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const events = await store.listContactEvents("LOC", "c1", { types: ["checkin_requested"] });
  assert.equal(events.length, 0, "silence is the whole point of an opt-out");
});

/* ---------- a lead they told us the timing of (2026-10-14) ---------- */

test("an agent who says the listing goes live next week gets a check-in that week, naming it", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "Nothing right now, but we're going on the market next week with one that needs a full remodel.",
    deps: { draft: async () => ({ ...DRAFT, intent: "other", confidence: "high", needsHuman: false, reply: "Sounds good, keep me posted.", propertyAddress: "" }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const events = await store.listContactEvents("LOC", "c1", { types: ["checkin_requested"] });
  const lead = events.find((e) => e.data?.kind === "lead");
  assert.ok(lead, JSON.stringify(events));
  assert.equal(lead.data.lead.what, "the listing");
  const days = (Date.parse(lead.data.dueAt) - Date.now()) / 86400000;
  assert.ok(days > 5 && days < 11, `about a week out, got ${days.toFixed(1)}`);
  assert.ok(!events.some((e) => e.data?.kind === "date"), "one check-in for one message, not two");
});

test("a lead said on a call books a check-in, from their side of the call only", async () => {
  _resetJobs();
  const { client } = ghlStub();
  const store = fakeStore();
  store.listOffers = async () => OFFERS;
  const transcript = "US: I'll circle back next week either way.\nTHEM: honestly we took it off the market, relisting in the spring once the tenant's out.";
  const { job } = await startReply({
    client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: transcript, channel: "sms", sendsEnabled: true,
    inboundKind: "call", call: { messageId: "m-lead", direction: "outbound", at: new Date().toISOString(), durationSec: 120, dedupeKey: "call:m-lead", transcript },
    deps: { draft: async () => ({ ...DRAFT, intent: "other", reply: "Good talking, I'll check back in the spring.", counterAmount: 0, propertyAddress: "" }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const events = await store.listContactEvents("LOC", "c1", { types: ["checkin_requested"] });
  const lead = events.find((e) => e.data?.kind === "lead");
  assert.ok(lead, JSON.stringify(events));
  assert.equal(lead.data.lead.via, "call");
  assert.equal(lead.data.lead.what, "relisting it");
  assert.equal(new Date(lead.data.dueAt).getUTCMonth(), 2, "March, not our 'next week'");
});

test("a lead months out leaves the 'nobody answered' net under a held reply in place", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = negotiationStore(NEGOTIATION_OFFER);
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "The seller wants to see proof of funds first. If not, she'll relist in the spring.",
    deps: { draft: async () => ({ ...DRAFT, intent: "proof_of_funds", confidence: "high", needsHuman: true,
      humanReason: "they want proof of funds", reply: "Let me get that over to you today.", propertyAddress: "12 Elm St" }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  const kinds = (await store.listContactEvents("LOC", "c1", { types: ["checkin_requested"] })).map((e) => e.data?.kind).sort();
  assert.deepEqual(kinds, ["lead", "unanswered"], JSON.stringify({ status: d.status, auto: d.autoSend, intent: d.intent }));
});

/* ---------- a burst never silences a thread (Colin Foote, 2026-09-15) ---------- */

test("a held third text lets the scheduled reply to the first two go, and waits on top of it", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore([{
    id: "sched", locationId: "LOC", contactId: "c1", status: "scheduled", channel: "sms",
    reply: "Running 15605 NE 1st by underwriting today. What kind of work does it need?",
    autoSend: { decided: true, reason: "" }, sendAt: new Date(Date.now() + 30000).toISOString(), createdAt: iso(60000),
  }]);
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "Buyer to pay my 3% unless list backs are willing. Then flexible",
    deps: { draft: async () => ({ ...DRAFT, intent: "other", confidence: "medium", needsHuman: false,
      reply: "Commission structure is my partner's call, I'll get you an answer today. What kind of work is it needing?", propertyAddress: "15605 NE 1st St" }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.notEqual(d.status, "scheduled", "the premise: the commission question waits for a person");
  assert.equal((await store.getReplyDraft("sched")).status, "scheduled", "the reply that was counting down still goes");
  assert.deepEqual(d.keptScheduledIds, ["sched"]);
  assert.deepEqual(d.supersededIds, []);
  assert.ok(d.warnings.some((w) => /still goes/.test(w)), d.warnings.join(" | "));
});

test("a text that turns the conversation still supersedes what was counting down", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore([{
    id: "sched", locationId: "LOC", contactId: "c1", status: "scheduled", channel: "sms",
    reply: "Running it today. What kind of work does it need?", autoSend: { decided: true, reason: "" },
    sendAt: new Date(Date.now() + 30000).toISOString(), createdAt: iso(60000),
  }]);
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "Actually never mind, seller just accepted another offer.",
    deps: { draft: async () => ({ ...DRAFT, intent: "rejection", confidence: "high", needsHuman: false, reply: "Understood, thanks for letting me know.", propertyAddress: "15605 NE 1st St" }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal((await store.getReplyDraft("sched")).status, "superseded", "a stale 'what work does it need?' must not go out after a no");
});

/* ---------- unsubscribed (DND) — flagged, never drafted (2026-09-16) ---------- */

// A blast reply to a buyer who had texted STOP failed "Cannot send message
// as +1425… has unsubscribed" and sat in Today as "Needs you". GHL records a
// STOP as dndSettings.SMS.status "permanent" with the top-level dnd false.
function ghlStubDnd(dndSettings) {
  const notes = []; const tagCalls = [];
  const client = { call: async (path, opts = {}) => {
    if (/^\/contacts\/c1$/.test(path) && !opts.method) return { contact: { id: "c1", firstName: "Abey", lastName: "G", tags: ["investor"], dnd: false, dndSettings } };
    if (path.endsWith("/notes")) { notes.push(opts.body.body); return {}; }
    if (path.endsWith("/tags")) { tagCalls.push([opts.method || "POST", opts.body.tags]); return {}; }
    if (path.endsWith("/customFields") && !opts.method) return { customFields: [] };
    if (path.startsWith("/conversations/search")) return { conversations: [] };
    return {};
  } };
  return { client, notes, tags: tagCalls };
}

test("a contact who texted STOP is held before the model is called, tagged, and never drafted", async () => {
  _resetJobs();
  const { client, tags } = ghlStubDnd({ SMS: { status: "permanent", message: "STOP_KEYWORD" } });
  const store = fakeStore();
  let modelCalls = 0;
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "Is that Snohomish one still available?",
    deps: { draft: async () => { modelCalls++; return DRAFT; } },
  });
  await settle();
  assert.equal(job.status, "held");
  assert.match(job.heldReason, /unsubscribed/);
  assert.equal(modelCalls, 0, "no draft, no model call");
  assert.ok(!job.draftId, "no draft row either");
  assert.ok(tags.some(([, t]) => t.includes("unsubscribed")), JSON.stringify(tags));
  const events = await store.listContactEvents("LOC", "c1", { types: ["unsubscribed"] });
  assert.equal(events.length, 1, "one timeline row, the flag");
});

test("a manual DND holds the same way; a contact GHL will text is not held", async () => {
  const { smsUnsubscribed } = await import("./ghl.js");
  assert.equal(smsUnsubscribed({ dnd: false, dndSettings: { SMS: { status: "permanent" } } }), true);
  assert.equal(smsUnsubscribed({ dnd: false, dndSettings: { SMS: { status: "active" } } }), true);
  assert.equal(smsUnsubscribed({ dnd: true }), true);
  assert.equal(smsUnsubscribed({ dnd: false, dndSettings: { SMS: { status: "inactive" } } }), false);
  assert.equal(smsUnsubscribed({ dnd: false, dndSettings: { Email: { status: "permanent" } } }), false, "an email DND is not a text DND");
  assert.equal(smsUnsubscribed(null), false);
});

test("a scheduled text to someone who unsubscribed since is dismissed, not sent and not handed back", async () => {
  const { sendReplyDraft } = await import("./reply-agent.js");
  const { client, tags } = ghlStubDnd({ SMS: { status: "permanent" } });
  const store = fakeStore([{ id: "d9", locationId: "LOC", contactId: "c1", status: "scheduled", channel: "sms", reply: "Package is on its way.", party: "investor", createdAt: iso(1000), flags: [] }]);
  store.getOffer = async () => null; store.listDeals = async () => [];
  const r = await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d9", live: true, auto: true });
  assert.equal(r.skipped, "they unsubscribed");
  const d = await store.getReplyDraft("d9");
  assert.equal(d.status, "dismissed");
  assert.match(d.flags.join(" "), /unsubscribed — not sent/);
  assert.ok(tags.some(([, t]) => t.includes("unsubscribed")));
});

/* ---------- we passed: our own pass ends the chasing (2026-09-22) ---------- */

// Joseph Brazen, Medina: the passed-offer check-in went out, the agent asked
// for best and final, and Matt marked the offer "we passed". Nothing the
// machine had queued about that house may go after that.
test("a queued check-in on a house we passed on since is dismissed, not sent", async () => {
  const { sendReplyDraft, stopMachineTextsForOffer } = await import("./reply-agent.js");
  const { client, tags } = ghlStub();
  const store = fakeStore([
    { id: "d1", locationId: "LOC", contactId: "c1", status: "scheduled", channel: "sms", party: "agent", createdAt: iso(1000), flags: [],
      reply: "Is the Medina lot still available?", inbound: "", outbound: { kind: "passed_checkin", offerId: "o1", address: "7 Elm St" } },
  ]);
  store.getOffer = async (id) => (id === "o1" ? { id: "o1", locationId: "LOC", contactId: "c1", address: "7 Elm St", status: "we_passed", statusHistory: [{ status: "passed" }, { status: "we_passed" }] } : null);
  const r = await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true, auto: true });
  assert.equal(r.skipped, "we passed on 7 Elm St");
  const d = await store.getReplyDraft("d1");
  assert.equal(d.status, "dismissed");
  assert.match(d.flags.join(" "), /we passed on 7 Elm St — not sent/);
  assert.ok(tags.some(([m]) => m === "DELETE"), "the draft tag comes off");
  assert.equal(typeof stopMachineTextsForOffer, "function");
});

// 3037 Massey Rd (2026-10-19): the promise check-in carried the address and
// no offer id, so the pass above never saw it, and "circling back on 3037
// Massey Rd" went to the agent six days after we passed on the house.
const MASSEY = { id: "o7", locationId: "LOC", contactId: "c1", address: "3037 Massey Rd, Everson, WA 98247", status: "we_passed", createdAt: iso(9 * 86400000), statusAt: iso(6 * 86400000) };

test("a queued check-in that names a house we passed on only by its address is dismissed, not sent", async () => {
  const { sendReplyDraft } = await import("./reply-agent.js");
  const { client } = ghlStub();
  const store = fakeStore([
    { id: "d2", locationId: "LOC", contactId: "c1", status: "scheduled", channel: "sms", party: "agent", createdAt: iso(1000), flags: [],
      reply: "Hey Kasi, circling back on 3037 Massey Rd.", inbound: "", outbound: { kind: "checkin_due", offerId: null, address: "3037 Massey Rd, Everson, WA 98247" } },
  ]);
  store.getOffer = async () => null;
  store.listOffers = async (loc, { contactId } = {}) => (contactId === "c1" ? [MASSEY] : []);
  const r = await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d2", live: true, auto: true });
  assert.equal(r.skipped, "we passed on 3037 Massey Rd, Everson, WA 98247");
  const d = await store.getReplyDraft("d2");
  assert.equal(d.status, "dismissed");
});

test("the machine never starts a check-in about a house we passed on, even with no offer row handed to it", async () => {
  _resetJobs();
  const store = fakeStore();
  store.listOffers = async (loc, { contactId } = {}) => (contactId === "c1" ? [MASSEY] : []);
  let drafted = false;
  const r = await startProactive({
    client: deadClient, locationId: "LOC", saved: CHECKINS_ON, store, contactId: "c1", kind: "checkin_due", offer: null,
    subject: { address: "3037 Massey Rd", phrase: "", sourceKind: "promise" }, sendsEnabled: true,
    deps: { draft: async () => { drafted = true; return DRAFT; } },
  });
  assert.equal(r.job, null);
  assert.match(r.skipped || "", /we passed on 3037 Massey Rd/);
  assert.equal(drafted, false);
});

/* ---------- you stopped outreach on the deal (2026-10-01) ---------- */

// 5232 S Yakima: Matt stopped outreach on the deal. Anything already counting
// down about it — a blast text, or the bot's reply to a buyer — must not go
// out by itself after that.
const STOPPED_DEAL = { id: "o9", locationId: "LOC", contactId: "agent1", address: "5232 South Yakima Avenue, Tacoma, WA 98408",
  deal: { stage: "under_contract", investors: [], outreachStopped: { at: iso(60000), by: "you" } } };

test("a queued blast on a deal you stopped outreach on is dismissed, not sent", async () => {
  const { sendReplyDraft } = await import("./reply-agent.js");
  const { client, tags } = ghlStub();
  const store = fakeStore([{ id: "d1", locationId: "LOC", contactId: "c1", status: "sending", channel: "sms", party: "investor", createdAt: iso(1000), flags: [],
    reply: "Hey Dana, got 5232 South Yakima Avenue in Tacoma under contract.", inbound: "", intent: "blast_open",
    outbound: { kind: "blast_open", offerId: "o9", address: STOPPED_DEAL.address } }]);
  store.getOffer = async (id) => (id === "o9" ? STOPPED_DEAL : null);
  const r = await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true, auto: true });
  assert.equal(r.skipped, "you stopped outreach on 5232 South Yakima Avenue");
  const d = await store.getReplyDraft("d1");
  assert.equal(d.status, "dismissed");
  assert.match(d.flags.join(" "), /you stopped outreach on 5232 South Yakima Avenue — not sent/);
  assert.ok(tags.some(([m]) => m === "DELETE"), "the draft tag comes off");
});

// 1146 N 77th, 2026-10-27: Matt stopped outreach to catch a wrong price, then
// sent the deal by hand. Every buyer who answered got nothing from the app:
// thirteen replies thrown away, the rest held. Matt: "The stop is really just
// for initial outreach going out to these people." Stop holds the texts the
// machine starts; a buyer who writes back is answered as on any other deal.
function sendingClient(sent) {
  return { call: async (path, opts = {}) => {
    if (/^\/contacts\/c1$/.test(path)) return { contact: { id: "c1", firstName: "Dana", tags: ["investor"] } };
    if (path.startsWith("/conversations/search")) return { conversations: [] };
    if (path.startsWith("/conversations/messages")) { sent.push(opts.body); return { messageId: "m1" }; }
    return {};
  } };
}

test("a buyer who passes on a deal you stopped outreach on still gets the bot's reply", async () => {
  const { sendReplyDraft } = await import("./reply-agent.js");
  const sent = [];
  const store = fakeStore([{ id: "d3", locationId: "LOC", contactId: "c1", status: "sending", channel: "sms", party: "investor", createdAt: iso(1000), flags: [],
    reply: "No problem, thanks for letting me know.", inbound: "We'll pass on this one", intent: "passing", propertyAddress: "5232 South Yakima Avenue, Tacoma" }]);
  store.getOffer = async () => null;
  store.listDeals = async () => [STOPPED_DEAL];
  const r = await sendReplyDraft({ client: sendingClient(sent), store, locationId: "LOC", draftId: "d3", live: true, auto: true, readThread: async () => "" });
  assert.ok(!r.skipped, JSON.stringify(r));
  assert.equal(sent.length, 1);
});

// Matt, 2026-10-28: "the outreach paused function should just be for initial
// outreach" — follow-ups and walkthrough reminders to a buyer already talking
// go too. Only the deal's first texts are held.
test("stopping outreach holds only the deal's first texts, never what answers or follows up a buyer", async () => {
  const { stoppedDealAction } = await import("./reply-agent.js");
  for (const kind of ["blast_open", "blast_nudge", "dataroom_nudge"]) {
    assert.equal(stoppedDealAction({ party: "investor", inbound: "", outbound: { kind } }), "dismiss", kind);
  }
  for (const intent of ["passing", "small_talk", "question", "interested", "wants_walkthrough"]) {
    assert.equal(stoppedDealAction({ party: "investor", inbound: "x", intent }), "reply", intent);
  }
  for (const kind of ["deal_followup", "showing_reminder", "showing_followup"]) {
    assert.equal(stoppedDealAction({ party: "investor", inbound: "", outbound: { kind } }), "reply", kind);
  }
  assert.equal(stoppedDealAction({ party: "investor", inbound: "", channel: "email", outbound: { kind: "blast_open", asked: true } }), "reply",
    "the deal they asked us to email them");
});

test("the bot's reply to a buyer about a deal you stopped outreach on sends like any other reply", async () => {
  const { sendReplyDraft } = await import("./reply-agent.js");
  const sent = [];
  const store = fakeStore([{ id: "d2", locationId: "LOC", contactId: "c1", status: "sending", channel: "sms", party: "investor", createdAt: iso(1000), flags: [],
    reply: "Lockbox on the side door, code is with the agent. Want Saturday at 10?", inbound: "How do I get in on Yakima?", intent: "question", propertyAddress: "5232 South Yakima Avenue, Tacoma" }]);
  store.getOffer = async () => null;
  store.listDeals = async () => [STOPPED_DEAL];
  const r = await sendReplyDraft({ client: sendingClient(sent), store, locationId: "LOC", draftId: "d2", live: true, auto: true, readThread: async () => "" });
  assert.ok(!r.skipped && !r.held, JSON.stringify(r));
  assert.equal(sent.length, 1);
  assert.equal((await store.getReplyDraft("d2")).status, "sent");
});

test("a walkthrough reminder on a deal you stopped outreach on still goes to the buyer coming", async () => {
  const { sendReplyDraft } = await import("./reply-agent.js");
  const sent = [];
  const store = fakeStore([{ id: "d4", locationId: "LOC", contactId: "c1", status: "sending", channel: "sms", party: "investor", createdAt: iso(1000), flags: [],
    reply: "See you tomorrow at 10 at Yakima.", inbound: "", intent: "showing_reminder", outbound: { kind: "showing_reminder", offerId: "o9", address: STOPPED_DEAL.address } }]);
  store.getOffer = async (id) => (id === "o9" ? STOPPED_DEAL : null);
  const r = await sendReplyDraft({ client: sendingClient(sent), store, locationId: "LOC", draftId: "d4", live: true, auto: true, readThread: async () => "" });
  assert.ok(!r.skipped, JSON.stringify(r));
  assert.equal(sent.length, 1);
});

test("pressing Stop pulls back the queued deal text but leaves a reply counting down to a buyer", async () => {
  const { stopDealOutreach } = await import("./reply-agent.js");
  const store = fakeStore([
    { id: "b1", locationId: "LOC", contactId: "c1", status: "scheduled", channel: "sms", party: "investor", createdAt: iso(1000), flags: [], sendAt: iso(-60000),
      reply: "Hey Dana, got 5232 South Yakima Avenue in Tacoma under contract.", inbound: "", intent: "blast_open", outbound: { kind: "blast_open", offerId: "o9", address: STOPPED_DEAL.address } },
    { id: "r1", locationId: "LOC", contactId: "c2", status: "scheduled", channel: "sms", party: "investor", createdAt: iso(1000), flags: [], sendAt: iso(-60000),
      reply: "Sure, here it is.", inbound: "Send me the package", intent: "interested", propertyAddress: "5232 South Yakima Avenue, Tacoma" },
  ]);
  const one = store.listReplyDrafts;
  store.listReplyDrafts = async (loc, o = {}) => (await one(loc, { ...o, status: null })).filter((d) => !o.status || [].concat(o.status).includes(d.status));
  const out = await stopDealOutreach({ client: null, store, locationId: "LOC", offer: STOPPED_DEAL });
  assert.deepEqual(out.dismissed, ["b1"]);
  assert.equal((await store.getReplyDraft("b1")).status, "dismissed");
  assert.equal((await store.getReplyDraft("r1")).status, "scheduled", "the reply still goes");
});

test("a buyer text about a different deal still goes when one deal's outreach is stopped", async () => {
  const { sendReplyDraft } = await import("./reply-agent.js");
  const sent = [];
  const client = { call: async (path, opts = {}) => {
    if (/^\/contacts\/c1$/.test(path)) return { contact: { id: "c1", firstName: "Dana", tags: ["investor"] } };
    if (path.startsWith("/conversations/search")) return { conversations: [] };
    if (path.startsWith("/conversations/messages")) { sent.push(opts.body); return { messageId: "m1" }; }
    return {};
  } };
  const store = fakeStore([{ id: "d3", locationId: "LOC", contactId: "c1", status: "sending", channel: "sms", party: "investor", createdAt: iso(1000), flags: [],
    reply: "Sure, sending it over.", inbound: "Can I see 7034 S K St?", intent: "question", propertyAddress: "7034 South K Street, Tacoma" }]);
  store.getOffer = async () => null;
  store.listDeals = async () => [STOPPED_DEAL, { id: "o7", locationId: "LOC", address: "7034 South K Street, Tacoma, WA", deal: { stage: "under_contract", investors: [] } }];
  const r = await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d3", live: true, auto: true, readThread: async () => "" });
  assert.ok(!r.skipped, JSON.stringify(r));
  assert.equal(sent.length, 1);
});

test("a check-in on a house THEY passed on still goes — that ladder is the point", async () => {
  const { sendReplyDraft } = await import("./reply-agent.js");
  const sent = [];
  const client = { call: async (path, opts = {}) => {
    if (/^\/contacts\/c1$/.test(path)) return { contact: { id: "c1", firstName: "Dana", tags: ["agent"] } };
    if (path.startsWith("/conversations/search")) return { conversations: [] };
    if (path.startsWith("/conversations/messages")) { sent.push(opts.body); return { messageId: "m1" }; }
    if (path.endsWith("/tags")) return {};
    return {};
  } };
  const store = fakeStore([
    { id: "d1", locationId: "LOC", contactId: "c1", status: "scheduled", channel: "sms", party: "agent", createdAt: iso(1000), flags: [],
      reply: "Any movement from the seller on 7 Elm?", inbound: "", outbound: { kind: "passed_checkin", offerId: "o1", address: "7 Elm St" } },
  ]);
  store.getOffer = async () => ({ id: "o1", locationId: "LOC", contactId: "c1", address: "7 Elm St", status: "passed", statusHistory: [{ status: "passed" }] });
  const r = await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true, auto: true, readThread: async () => "" });
  assert.ok(!r.skipped, JSON.stringify(r));
  assert.equal(sent.length, 1);
});

test("marking we passed clears every queued machine text about that house and leaves replies alone", async () => {
  const { stopMachineTextsForOffer } = await import("./reply-agent.js");
  const { client } = ghlStub();
  const store = fakeStore([
    { id: "d1", locationId: "LOC", contactId: "c1", status: "scheduled", party: "agent", createdAt: iso(3000), flags: [], reply: "x", inbound: "", outbound: { kind: "passed_checkin", offerId: "o1" } },
    { id: "d2", locationId: "LOC", contactId: "c1", status: "draft", party: "agent", createdAt: iso(2000), flags: [], reply: "x", inbound: "", outbound: { kind: "price_drop", offerId: "o1" } },
    // A reply to something they said is an answer, not outreach.
    { id: "d3", locationId: "LOC", contactId: "c1", status: "draft", party: "agent", createdAt: iso(1000), flags: [], reply: "x", inbound: "Flexible based on price", outbound: null },
    // Another house of theirs keeps its nudge.
    { id: "d4", locationId: "LOC", contactId: "c1", status: "scheduled", party: "agent", createdAt: iso(500), flags: [], reply: "x", inbound: "", outbound: { kind: "offer_nudge", offerId: "o2" } },
  ]);
  const stopped = await stopMachineTextsForOffer({ client, store, locationId: "LOC", offer: { id: "o1", contactId: "c1", address: "7 Elm St" } });
  assert.deepEqual(stopped.sort(), ["d1", "d2"]);
  assert.equal((await store.getReplyDraft("d1")).status, "dismissed");
  assert.equal((await store.getReplyDraft("d2")).status, "dismissed");
  assert.equal((await store.getReplyDraft("d3")).status, "draft");
  assert.equal((await store.getReplyDraft("d4")).status, "scheduled");
});

/* ---------- a hold before any draft is on the record (2026-09-22) ---------- */

test("a reply the bot-off tag holds before drafting leaves a reply_held row the audit can read", async () => {
  _resetJobs();
  const client = { call: async (path) => {
    if (/^\/contacts\/c1$/.test(path)) return { contact: { id: "c1", firstName: "Michael", tags: ["agent", "stop bot"] } };
    if (path.startsWith("/conversations/search")) return { conversations: [] };
    return {};
  } };
  const store = fakeStore();
  let modelCalls = 0;
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "we received an offer late this morning",
    deps: { draft: async () => { modelCalls++; return DRAFT; } },
  });
  await settle();
  assert.equal(job.status, "held");
  assert.match(job.heldReason, /bot is off for this contact/);
  assert.equal(modelCalls, 0);
  const rows = await store.listContactEvents("LOC", "c1", { types: ["reply_held"] });
  assert.equal(rows.length, 1);
  assert.match(rows[0].data.reason, /tag: stop bot/);
});

/* ---------- the nightly audit's release (2026-09-16) ---------- */

test("a draft held only as a person's call is released when the audit asks; one the gates caught never is", async () => {
  const { releaseForAudit } = await import("./reply-agent.js");
  const gateOk = { ok: true, flags: [] };
  const draft = { intent: "counter", reply: "Let me run that by my partner.", needsHuman: false };
  const held = { send: false, code: "never_auto", reason: "a counter is a person's call" };
  assert.equal(releaseForAudit({ auto: held, gate: gateOk, draft, deps: {} }).send, false, "only when asked");
  const r = releaseForAudit({ auto: held, gate: gateOk, draft, deps: { releaseHeld: true } });
  assert.equal(r.send, true);
  assert.match(r.reason, /released by the nightly audit/);
  assert.equal(releaseForAudit({ auto: { send: false, code: "gates", reason: "needs a person: names 500k" }, gate: { ok: false, flags: ["x"] }, draft, deps: { releaseHeld: true } }).send, false, "the money guard is never released");
  assert.equal(releaseForAudit({ auto: held, gate: gateOk, draft: { ...draft, needsHuman: true }, deps: { releaseHeld: true } }).send, false);
  assert.equal(releaseForAudit({ auto: { send: false, code: "human_active", reason: "you have the thread" }, gate: gateOk, draft, deps: { releaseHeld: true } }).send, false, "a person's thread stays theirs");
  assert.equal(releaseForAudit({ auto: held, gate: gateOk, draft: { ...draft, intent: "small_talk" }, deps: { releaseHeld: true } }).send, false);
  assert.equal(releaseForAudit({ auto: { send: false, code: "not_allowlisted", reason: "off the list" }, gate: gateOk, draft: { ...draft, intent: "partner_answer" }, deps: { releaseHeld: true } }).send, false,
    "the owner's own answer waits for the owner's Send");
});

test("a never-auto intent's reply passes the gates as locked-but-clean, and the audit releases exactly that", async () => {
  const { releaseForAudit } = await import("./reply-agent.js");
  // How evaluateReplyGates reports a counter reply that named no numbers:
  // not ok (the lock is a flag), locked, and clean apart from the lock.
  const locked = { ok: false, flags: ["a counter is a person's call"], locked: "a counter is a person's call", clean: true };
  const held = { send: false, code: "never_auto", reason: "a counter is a person's call" };
  const draft = { intent: "counter", reply: "Let me run that by my partner.", needsHuman: false };
  assert.equal(releaseForAudit({ auto: held, gate: locked, draft, deps: { releaseHeld: true } }).send, true);
  const dirty = { ...locked, flags: [...locked.flags, "the draft names 500k, which is not in the offer book"], clean: false };
  assert.equal(releaseForAudit({ auto: { send: false, code: "gates", reason: "needs a person: names 500k" }, gate: dirty, draft, deps: { releaseHeld: true } }).send, false);
});

// The 2026-12-05 audit: an owner on a luxury lot is Matt's to answer
// (Autopilot → Lots: the bot drafts, you send), but owner_lane was held for a
// person and not on the never-release list, so the 7pm audit sent a clean
// owner draft as "a holding reply".
test("a lot owner's reply is never sent by the audit", async () => {
  const { releaseForAudit, decideAutoSend } = await import("./reply-agent.js");
  const { releasableHeld } = await import("./shared/conversation-audit.js");
  const gateOk = { ok: true, flags: [] };
  const cfg = { enabled: true, parties: { agent: { autoSend: { enabled: true, intents: ["question"] } } }, autoSend: { channels: ["sms"] } };
  const held = decideAutoSend({ gate: gateOk, party: "agent", intent: "question", config: cfg, sendsEnabled: true, lane: "owner", laneBot: "draft" });
  assert.equal(held.code, "owner_lane");
  const draft = { party: "agent", intent: "question", reply: "Thanks for getting back to me. Happy to talk whenever suits you.", needsHuman: false };
  // The audit's redraft, at 7pm and by day.
  assert.equal(releaseForAudit({ auto: held, gate: gateOk, draft, deps: { releaseHeld: true } }).send, false, "not at 7pm");
  assert.equal(releaseForAudit({ auto: held, gate: gateOk, draft, deps: { releaseHeld: true, releaseByDay: true, releaseOther: true } }).send, false, "not by day");
  // The audit's release of the held draft as it stands.
  const now = Date.parse("2026-12-03T03:00:00Z");
  const row = { ...draft, status: "draft", gateClean: true, autoSendable: true, createdAt: new Date(now - 3 * 3600000).toISOString(),
    autoSend: { decided: false, reason: held.reason }, flags: [] };
  assert.equal(releasableHeld(row, { loose: true, mode: "night", now }), false, "the 7pm audit leaves it for Matt");
  assert.equal(releasableHeld(row, { loose: true, mode: "day", releaseMinAgeMin: 0, releaseOther: true, now }), false, "so does the daytime pass");
  // Autopilot → Lots set to let the bot send: no hold, nothing for the audit to release.
  assert.equal(decideAutoSend({ gate: gateOk, party: "agent", intent: "question", config: cfg, sendsEnabled: true, lane: "owner", laneBot: "send" }).send, true);
});

test("a counter the daytime pass redrafts still waits for Matt — by day a person's call is never released", async () => {
  const { releaseForAudit } = await import("./reply-agent.js");
  const locked = { ok: false, flags: ["a counter is a person's call"], locked: "a counter is a person's call", clean: true };
  const held = { send: false, code: "never_auto", reason: "a counter is a person's call" };
  const day = { releaseHeld: true, releaseByDay: true };
  for (const intent of ["counter", "acceptance", "wants_call", "scheduling", "proof_of_funds"]) {
    const draft = { party: "agent", intent, reply: "Let me run that by my partner.", needsHuman: false };
    assert.equal(releaseForAudit({ auto: held, gate: locked, draft, deps: day }).send, false, `${intent} by day`);
    assert.equal(releaseForAudit({ auto: held, gate: locked, draft, deps: { releaseHeld: true } }).send, true, `${intent} at 7pm, as before`);
  }
  const other = { party: "agent", intent: "other", reply: "Thanks, I'll take a look.", needsHuman: false };
  assert.equal(releaseForAudit({ auto: held, gate: locked, draft: other, deps: day }).send, false, "a reply it couldn't place waits by day unless switched on");
  assert.equal(releaseForAudit({ auto: held, gate: locked, draft: other, deps: { ...day, releaseOther: true } }).send, true, "and goes when it is");
  assert.equal(releaseForAudit({ auto: held, gate: locked, draft: { ...other, party: "investor" }, deps: { ...day, releaseOther: true } }).send, false, "never an investor's by day");
  assert.equal(releaseForAudit({ auto: { send: false, code: "not_allowlisted", reason: "off the list" }, gate: { ok: true, flags: [] }, draft: { party: "agent", intent: "question", reply: "Sure thing.", needsHuman: false }, deps: day }).send, true,
    "a reply held only because its intent is off the list still goes by day");
});

test("the list price said in words is their floor, and a soft floor out of reach is a pass, not a round", async () => {
  // Bryce Buri (2026-09-16): our 900k, "far too low", asked where the seller
  // needs to be — "Current list price". No digits in the message; the list
  // price is the number, and it's a pass.
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  // No list price on the offer (a published held draft carries none): the
  // seller's ask on the timeline is the list price.
  const store = negotiationStore(NEGOTIATION_OFFER);
  await store.appendContactEvents("LOC", "c1", [{ type: "property_details", at: new Date().toISOString(), address: "12 Elm St, Seattle, WA 98101", data: { sellerAsk: 470000 }, dedupeKey: "pd:1" }]);
  const { job } = await startReply({
    client, locationId: "LOC", saved: bandSaved(), store, contactId: "c1", sendsEnabled: true,
    message: "Current list price",
    deps: { draft: async () => ({ ...DRAFT, intent: "rejection", confidence: "high", needsHuman: false, counterAmount: 0,
      reply: "Any chance they'd counter?", propertyAddress: "12 Elm St" }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.counterAmount, 470000, "their floor is the list price");
  assert.equal(d.intent, "rejection");
  assert.match(d.reply, /too far apart on this one, so I'll pass/);
  assert.ok(d.actions.some((a) => a.type === "mark_offer_passed"), "filed as they passed");
  assert.ok(d.actions.some((a) => a.type === "add_tags" && a.tags.includes("tier-3")), "and Tier 3");

  // Softly put, but 40% past the most we'd pay: no round, a pass.
  _resetJobs();
  const store2 = negotiationStore(NEGOTIATION_OFFER);
  const r2 = await startReply({
    client, locationId: "LOC", saved: bandSaved(), store: store2, contactId: "c1", sendsEnabled: true,
    message: "If you were more around $505k we would consider it most likely.",
    deps: { draft: async () => ({ ...DRAFT, intent: "counter", confidence: "high", needsHuman: false, counterAmount: 505000,
      reply: "Let me run that by my partner.", propertyAddress: "12 Elm St" }) },
  });
  await settle();
  const d2 = await store2.getReplyDraft(r2.job.draftId);
  assert.equal(d2.intent, "rejection");
  assert.match(d2.summary, /filed as a pass/);
});

test("the agent's words read as a deal signal; a no or a hedge the other way does not", async () => {
  const { dealSignalFromText: f } = await import("./shared/conversation-ai.js");
  assert.equal(f("That might work. Let me talk to them"), "warm");
  assert.equal(f("you're getting closer"), "warm");
  assert.equal(f("Let's present it"), "presenting");
  assert.equal(f("I will run it by them"), "presenting");
  assert.equal(f("Sure, I'll write it up tonight"), "writing_up");
  for (const no of ["that wont work", "I don't think that would work for them", "probably not going to work", "That is way too low", "Sounds good!", "Not a fixer. Thanks"]) assert.equal(f(no), "", no);
});

test("an agent warming to our number raises the offer's heat; a rejection never does", async () => {
  for (const [message, draft, want] of [
    ["That might work. Let me talk to them", { intent: "other", dealSignal: "" }, "warm"],              // the words alone
    ["ok", { intent: "other", dealSignal: "writing_up" }, "writing_up"],                                   // the model's read
    ["That might work for someone else, we're passing", { intent: "rejection", dealSignal: "warm" }, null],
  ]) {
    _resetJobs();
    const { client } = ghlStubFor(["agent"]);
    const calls = [];
    const { job } = await startReply({
      client, locationId: "LOC", saved: STARTER_NOW, store: fakeStore(), contactId: "c1", message,
      deps: {
        draft: async () => ({ ...DRAFT, propertyAddress: "12 Elm St, Renton, WA 98056", reply: "Appreciate it.", ...draft }),
        raiseOfferHeat: async (args) => { calls.push(args); return { ok: true, raised: true, address: args.addressHint }; },
      },
    });
    await settle();
    assert.equal(job.status, "done", job.error);
    if (want) { assert.equal(calls.length, 1, message); assert.equal(calls[0].signal, want); assert.equal(calls[0].contactId, "c1"); }
    else assert.equal(calls.length, 0, message);
  }
});

// 3831 Bagley Ave N (2026-10-13): "I have to respond to that one other
// offer" and "a signed back up at 750k" never touched the machine's
// off-market mark. 1538 NW 61st St (2026-10-19): "Just sent you the offer for
// your signature" on a house the app had only as a held draft; Matt signed
// eight minutes later and the app heard of it the next morning.
test("an agent who mentions a backup offer takes off the machine's off-market mark, and paper to sign is noted", async () => {
  for (const [message, want] of [
    ["Try to get in today -- because I have to respond to that one other offer", { onMarket: "have to respond to", paper: "" }],
    ["No, we have a back up at $750k. Please just cancel on inspection", { onMarket: "back up at", paper: "" }],
    ["Just sent you the offer for your signature. Please let me know if you have any questions.", { onMarket: "", paper: "sent_to_sign" }],
    ["She accepted and we have mutual agreement. I just emailed it to you.", { onMarket: "", paper: "signed" }],
    ["It's a teardown.", null],
  ]) {
    _resetJobs();
    const { client } = ghlStubFor(["agent"]);
    const calls = [];
    const { job } = await startReply({
      client, locationId: "LOC", saved: STARTER_NOW, store: fakeStore(), contactId: "c1", message,
      deps: {
        draft: async () => ({ ...DRAFT, propertyAddress: "", reply: "Thanks.", intent: "other", dealSignal: "" }),
        noteHouseWords: async (args) => { calls.push(args); return { ok: true, address: "12 Elm St" }; },
      },
    });
    await settle();
    assert.equal(job.status, "done", job.error);
    if (!want) { assert.equal(calls.length, 0, message); continue; }
    assert.equal(calls.length, 1, message);
    assert.equal(calls[0].onMarket, want.onMarket, message);
    assert.equal(calls[0].paper, want.paper, message);
  }
});

// 1010 Bellevue (2026-10-04): "If you would like to make an offer closer to
// where they are at, that may get them to move on it" — the model read
// "warm" and the Desk called the house hot. And 831 NW 52nd's "seller is
// having second thoughts" left the heat on.
test("an agent asking us to come up never makes the offer hot, and cools heat the conversation set", async () => {
  for (const [message, draft] of [
    ["If you would like to make an offer closer to where they are at, that may get them to move on it.", { intent: "counter", dealSignal: "warm" }],
    ["They are content on sitting with the tenants unless you want to come closer to where they are.", { intent: "other", dealSignal: "warm" }],
    ["Hi Matt, seller is having second thoughts and may just want to hold tight. Too low a margin.", { intent: "status_check", dealSignal: "" }],
  ]) {
    _resetJobs();
    const { client } = ghlStubFor(["agent"]);
    const raised = [], cooled = [];
    const { job } = await startReply({
      client, locationId: "LOC", saved: STARTER_NOW, store: fakeStore(), contactId: "c1", message,
      deps: {
        draft: async () => ({ ...DRAFT, propertyAddress: "10 Bellevue Ct E, Seattle, WA 98102", reply: "Understood.", ...draft }),
        raiseOfferHeat: async (args) => { raised.push(args); return { ok: true, raised: true, address: args.addressHint }; },
        coolOfferHeat: async (args) => { cooled.push(args); return { ok: true, cooled: true, address: args.addressHint }; },
      },
    });
    await settle();
    assert.equal(job.status, "done", job.error);
    assert.equal(raised.length, 0, message);
    assert.equal(cooled.length, 1, message);
  }
});

test("our own offer letter echoed back as their message is nothing to answer: no draft, no heat", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const raised = [];
  const r = await startReply({
    client, locationId: "LOC", saved: STARTER_NOW, store, contactId: "c1",
    message: "Hi Dana, Please find our letter of intent on 12 Elm St, Renton, WA 98056 attached — $340,875, cash, as-is. If the seller's open to it, could you represent us and write it up on NWMLS forms for us to sign?",
    deps: { draft: async () => ({ ...DRAFT, reply: "Having trouble getting that email out." }), raiseOfferHeat: async (a) => { raised.push(a); return { ok: true }; } },
  });
  assert.equal(r.job, null);
  assert.equal(r.echo, true);
  assert.match(r.skipped, /echoed back/);
  await settle();
  assert.equal(raised.length, 0);
  // Their own words with our letter quoted under them are theirs: answered.
  const { isOurEcho } = await import("./reply-agent.js");
  const quoted = "Thanks Matt, the seller wants to counter at 360. Can you do that?\n\nOn Fri, Matt wrote:\n> Hi Dana, Please find our letter of intent on 12 Elm St attached";
  assert.equal(await isOurEcho({ store: fakeStore(), locationId: "LOC", contactId: "c1", message: quoted }), false);
});

test("'my email is …, please cc …' emails the documents there; the text only says so if it went", async () => {
  const MSG = "My email is Ldedinsky3@gmail.com, please cc info@homesteadhomegroup.com I will get it in front of them";
  for (const went of [true, false]) {
    _resetJobs();
    const { client } = ghlStubFor(["agent"]);
    const store = fakeStore();
    const sends = [];
    const { job } = await startReply({
      client, locationId: "LOC", saved: STARTER_NOW, store, contactId: "c1", message: MSG,
      deps: {
        draft: async () => ({ ...DRAFT, intent: "question", propertyAddress: "3618 Chrisella Rd E, Edgewood, WA 98372", reply: "Good catch, sending to you with info copied." }),
        sendOfferDocs: async (args) => { sends.push(args); return went ? { ok: true, address: "3618 Chrisella Rd E", channels: ["email"], emailTo: args.emailTo } : { ok: false, reason: "the email didn't go — GHL 400" }; },
      },
    });
    await settle();
    assert.equal(job.status, "done", job.error);
    assert.equal(sends.length, 1);
    assert.deepEqual([sends[0].channels, sends[0].emailTo, sends[0].emailCc], [["email"], "Ldedinsky3@gmail.com", ["info@homesteadhomegroup.com"]]);
    const d = await store.getReplyDraft(job.draftId);
    if (went) assert.match(d.reply, /Just emailed it to Ldedinsky3@gmail\.com with info@homesteadhomegroup\.com copied/);
    else {
      assert.match(d.reply, /Having trouble getting that email out/);
      assert.notEqual(d.status, "sent"); assert.notEqual(d.status, "scheduled");
      assert.ok((d.flags || []).some((f) => /didn't go/.test(f)));
    }
  }
});

/* ---------- the hot push never asks for a contract (2026-09-17) ---------- */

test("a hot push that says PSA or contract is held: we ask for the NWMLS offer, never our paper", async () => {
  const { evaluateReplyGates } = await import("./reply-agent.js");
  const gate = (reply) => evaluateReplyGates({ draft: { intent: "hot_push", reply, confidence: "high", needsHuman: false }, party: "agent", allowedAmounts: [410000], forbiddenAmounts: [], inboundMessage: "", channel: "sms", style: {}, minConfidence: "medium", holdOnNeedsHuman: false });
  assert.equal(gate("Glad 410 works. Could you write it up on the NWMLS forms and send it over for us to sign?").flags.some((f) => /NWMLS offer/.test(f)), false);
  assert.ok(gate("Glad 410 works. I'll send over our PSA today.").flags.some((f) => /NWMLS offer/.test(f)));
  assert.ok(gate("Great, I'll get a contract over to you.").flags.some((f) => /NWMLS offer/.test(f)));
  const other = evaluateReplyGates({ draft: { intent: "question", reply: "Once it's under contract we close in two weeks.", confidence: "high", needsHuman: false }, party: "agent", allowedAmounts: [], forbiddenAmounts: [], inboundMessage: "", channel: "sms", style: {}, minConfidence: "medium", holdOnNeedsHuman: false });
  assert.equal(other.flags.some((f) => /NWMLS offer/.test(f)), false, "only the hot push is held to this");
});

/* ---------- the investor band reads the deal (2026-09-17) ---------- */

const IDEAL = { id: "deal1", locationId: "LOC", address: "23706 138th Dr SE, Snohomish, WA 98296", cashAmount: 400000,
  deal: { stage: "under_contract", contractPrice: 400000, assignmentFee: 25000, investors: [{ contactId: "b1", status: "evaluating" }] } };
const investorStore = ({ deals = [IDEAL], drafts = [], rooms = [] } = {}) => ({
  async listDeals() { return deals; },
  async listDatarooms() { return rooms; },
  async listReplyDrafts() { return drafts; },
});
const iCfg = (on = true) => normalizeConversationAi({ enabled: true, parties: { investor: { priceBand: { enabled: on } } } });
const iDraft = (over = {}) => ({ intent: "price_pushback", counterAmount: 415000, confidence: "high", needsHuman: false, propertyAddress: IDEAL.address, ...over });
const iJob = (message = "I could do 415k on this one") => ({ contactId: "b1", message });

test("the investor band reads the buyer's own deal: contract plus fee is the asking price, and their typed number above the floor opens it", async () => {
  const v = await evaluateBandFor({ store: investorStore(), locationId: "LOC", party: "investor", config: iCfg(), saved: {}, draft: iDraft(), job: iJob(), now: Date.now() });
  assert.equal(v.kind, "investor_band");
  assert.equal(v.passed, true, v.reason);
  assert.equal(v.asking, 425000);
  assert.equal(v.releaseAmount, 415000);
});

test("with the band off a price pushback is still yours, and nothing is read", async () => {
  let reads = 0;
  const store = { ...investorStore(), async listDeals() { reads++; return [IDEAL]; } };
  assert.equal(await evaluateBandFor({ store, locationId: "LOC", party: "investor", config: iCfg(false), saved: {}, draft: iDraft(), job: iJob(), now: Date.now() }), null);
  assert.equal(reads, 0);
});

test("the dataroom's own headline is the asking price when the buyer has seen one", async () => {
  const rooms = [{ id: "r1", status: "active", kind: "deal", snapshot: { numbers: { investorPrice: 440000 } } }];
  const v = await evaluateBandFor({ store: investorStore({ rooms }), locationId: "LOC", party: "investor", config: iCfg(), saved: {}, draft: iDraft(), job: iJob(), now: Date.now() });
  assert.equal(v.asking, 440000);
  assert.equal(v.passed, false, "415k is more than five percent under 440k");
});

test("the daily cap counts investor releases from the store, and the agent's band does not eat it", async () => {
  const today = new Date().toISOString();
  const agentRelease = { id: "x", createdAt: today, exception: { kind: "counter_band", passed: true } };
  const open = await evaluateBandFor({ store: investorStore({ drafts: [agentRelease] }), locationId: "LOC", party: "investor", config: iCfg(), saved: {}, draft: iDraft(), job: iJob(), now: Date.now() });
  assert.equal(open.passed, true, open.reason);
  const used = { id: "y", createdAt: today, exception: { kind: "investor_band", passed: true } };
  const shut = await evaluateBandFor({ store: investorStore({ drafts: [used] }), locationId: "LOC", party: "investor", config: iCfg(), saved: {}, draft: iDraft(), job: iJob(), now: Date.now() });
  assert.equal(shut.passed, false);
  assert.match(shut.reason, /1 of 1 today/);
  const { bandReleasesToday } = await import("./reply-agent.js");
  assert.equal(await bandReleasesToday({ store: investorStore({ drafts: [agentRelease, used] }), locationId: "LOC" }), 1, "and the investor's does not eat the agent's");
});

test("a buyer on two live deals who names no address is a person's call", async () => {
  const other = { ...IDEAL, id: "deal2", address: "9 Oak St, Kent, WA", deal: { ...IDEAL.deal } };
  const v = await evaluateBandFor({ store: investorStore({ deals: [IDEAL, other] }), locationId: "LOC", party: "investor", config: iCfg(), saved: {}, draft: iDraft({ propertyAddress: "" }), job: iJob(), now: Date.now() });
  assert.equal(v.passed, false);
  assert.equal(v.checks.find((c) => !c.ok && c.name === "one_deal")?.name, "one_deal");
});

/* ---------- we buy with a hard money loan, not all cash (10917 48th St E, 2026-09-27) ---------- */

// The bot told a listing agent "We can close 10 to 14 days, cash" and "cash
// means no lender and no appraisal contingency at all". We fund with a hard
// money loan; the agent caught it and asked on a call whether we were real.
test("telling a listing agent we pay cash with no lender is held — we buy with a hard money loan", () => {
  for (const reply of [
    "We can close 10 to 14 days, cash. The inspection window is what lets us buy as-is with no lender or appraisal contingency.",
    "Right, cash means no lender and no appraisal contingency at all.",
    "It's an all cash purchase, as-is.",
    "We're paying cash so it's a quick close.",
  ]) {
    const g = gate({ reply }, { inboundMessage: "How long for closing?" });
    assert.equal(g.ok, false, reply);
    assert.match(g.flags.join(" · "), /hard money/i, reply);
  }
  const ok = gate(
    { reply: "It's funded with a hard money loan, as-is. 10 to 14 day inspection and we close in roughly 10 to 21 days from acceptance." },
    { inboundMessage: "Just confused about the no lender comment if you're paying cash." }
  );
  assert.deepEqual(ok.flags, []);
  // How we describe ourselves in an opener is not a funding claim.
  assert.deepEqual(gate({ reply: "Saw your listing on Main St. We buy houses as-is for cash and close fast. Got anything that needs work?" }, {}).flags, []);
});

// 2026-11-09: a 10 to 14 day close "with cash" went out against our 10 to 21 day hard money terms.
test("a reply that says we close in 10 to 14 days with cash is caught", () => {
  for (const reply of ["We buy with cash, 10-14 day closes, so the seller isn't waiting on a bank.", "With cash we can do a 10 to 14 day close on Elm.",
    "We can close in 7 days if the seller needs it."]) {
    const g = gate({ reply }, { inboundMessage: "How fast can you close?" });
    assert.equal(g.ok, false, reply);
    assert.match(g.flags.join(" · "), /hard money/i, reply);
  }
  // Our own soonest close is the setting's: at 7 days, a 7 day close is a promise we keep.
  assert.deepEqual(gate({ reply: "We can close in 7 days if the seller needs it." }, { inboundMessage: "How fast can you close?", closeDaysMin: 7 }).flags, []);
  assert.deepEqual(gate({ reply: "Funded with a hard money loan, we close in roughly 10 to 21 days from acceptance." }, { inboundMessage: "How fast can you close?" }).flags, []);
});

/* ---------- the number we came down to, and the terms we always write (Kimberly Pettie, 2026-09-18) ---------- */

test("restating the offer-book number after we came down to a lower one is held", () => {
  const g = gate(
    { reply: "Yep, still good. 71k as-is, quick close. Want to write it up on NWMLS forms for us to sign?" },
    { allowedAmounts: [65000], staleAmounts: [71075], inboundMessage: "Just wanted to see if this offer is still good?" }
  );
  assert.equal(g.ok, false);
  assert.match(g.flags.join(" · "), /71,000.*came down/i);
  const ok = gate(
    { reply: "Yep, still good. 65k as-is, quick close." },
    { allowedAmounts: [65000], staleAmounts: [71075], inboundMessage: "Just wanted to see if this offer is still good?" }
  );
  assert.deepEqual(ok.flags, []);
});

test("'Earnest? Inspection?' answered with 'let me confirm with my partner' is held — those are standing terms", () => {
  const inbound = "Want to make sure before we write anything up\n71k\nEarnest?\nInspection?";
  const g = gate(
    { reply: "71k is right. Let me confirm earnest and the inspection window with my partner and I'll come back to you today." },
    { allowedAmounts: [71000, 1000], inboundMessage: inbound }
  );
  assert.equal(g.ok, false);
  assert.match(g.flags.join(" · "), /write-up terms/i);
  const ok = gate(
    { reply: "71k is right. 1k earnest, preferably due after inspection, 14 day inspection, and make it out to Matthew Shepherd and/or assigns." },
    { allowedAmounts: [71000, 1000], inboundMessage: inbound }
  );
  assert.deepEqual(ok.flags, []);
});

/* ---------- the check-in between deals (buyer-pulse.js) ---------- */

// Without "investor" or "wholesale": those got the old wording blocked by the
// carriers (2026-10-02, shared/carrier-words.js).
// 2026-11-09: short, one question (shared/voice.js holds a 250-character
// pulse with two).
const PULSE_TEXT = "Hey Dana, sorry the couple of deals I sent weren't a fit. What are you buying right now, so what I send is relevant?";
const PULSE_SUBJECT = { dealsSent: 2, conversed: false, lastBuyCity: "Renton", lastBuyYear: 2025, cities: ["Renton"], types: ["flip"], buyBox: "" };

test("a pulse check is the bot's own message to a buyer: their clues go to the model, and it waits as a draft", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["investor"]);
  const store = fakeStore();
  let seen;
  const { job, skipped } = await startProactive({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", kind: "buyer_pulse", subject: PULSE_SUBJECT, sendsEnabled: true,
    deps: { draft: async (args) => { seen = args; return { ...DRAFT, intent: "buyer_pulse", reply: PULSE_TEXT, summary: "Pulse check." }; } },
  });
  assert.equal(skipped, null);
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(seen.party, "investor");
  assert.equal(seen.outbound.kind, "buyer_pulse");
  assert.equal(seen.outbound.lastBuyCity, "Renton");
  assert.equal(seen.outbound.address, "", "there is no property in it");
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.intent, "buyer_pulse");
  assert.equal(d.party, "investor");
  assert.equal(d.status, "draft", "not on any auto-send list, so it waits for a person");
  assert.equal(d.autoSend.decided, false);
});

test("with the pulse's own send switch it goes on its clock; a number in it still holds it", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["investor"]);
  const store = fakeStore();
  const deps = { releaseHeld: true, releaseReason: "the pulse check may send itself", now: () => NOW, random: () => 0 };
  const { job } = await startProactive({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", kind: "buyer_pulse", subject: PULSE_SUBJECT, sendsEnabled: true,
    deps: { ...deps, draft: async () => ({ ...DRAFT, intent: "buyer_pulse", reply: PULSE_TEXT }) },
  });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.status, "scheduled", d.autoSend?.reason);
  assert.match(d.autoSend.reason, /pulse check may send itself/);

  _resetJobs();
  const store2 = fakeStore();
  const { job: j2 } = await startProactive({
    client, locationId: "LOC", saved: STARTER_SAVED, store: store2, contactId: "c1", kind: "buyer_pulse", subject: PULSE_SUBJECT, sendsEnabled: true,
    deps: { ...deps, draft: async () => ({ ...DRAFT, intent: "buyer_pulse", reply: "Hey Dana, got one in Renton at $310,000 coming up. Are you buying right now?" }) },
  });
  await settle();
  assert.equal(j2.status, "held", "the money guard outranks the switch");
  assert.match(j2.heldReason, /dropped, not sent/);
  assert.equal(j2.draftId, null);
});

test("a buyer tagged hands-off gets no pulse check drafted at all", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["investor", "stop bot"]);
  let drafted = 0;
  const { job } = await startProactive({
    client, locationId: "LOC", saved: STARTER_SAVED, store: fakeStore(), contactId: "c1", kind: "buyer_pulse", subject: PULSE_SUBJECT, sendsEnabled: true,
    deps: { releaseHeld: true, draft: async () => { drafted++; return DRAFT; } },
  });
  await settle();
  assert.equal(job.status, "held");
  assert.equal(drafted, 0);
});

/* ---------- the GHL workflow's first text is not a person in the thread ---------- */

test("an agent who answers the workflow's first text within minutes gets an answer, not 'you have the thread'", async () => {
  const stamp = (minAgo) => new Date(Date.now() - minAgo * 60000).toISOString().slice(0, 16).replace("T", " ");
  const store = fakeStore([]);
  const first = `[${stamp(5)}] US sms: Hi Brenton, came across your listing at 719 S Sprague Ave. I'm in Seattle and looking for my next flip project anywher in greater Seatac. Is this one a bit of a project, or pretty turnkey? And if you've got other fixers on your radar, I'm all ears. No worries if not can stop Thanks, Matt\n[${stamp(1)}] THEM sms: It's already been flipped`;
  assert.equal(await humanHasThread({ store, locationId: "LOC", contactId: "c1", transcript: first, minutes: 30 }), null);
  const followUp = `[${stamp(5)}] US sms: Hey Brenton, circling back on fixers in your area. No worries if not can stop\n[${stamp(1)}] THEM sms: nothing right now`;
  assert.equal(await humanHasThread({ store, locationId: "LOC", contactId: "c1", transcript: followUp, minutes: 30 }), null, "the follow-up workflow's template too");
  const typed = `[${stamp(5)}] US sms: Hey Brenton, Matt here, I'll call you in ten about Sprague.\n[${stamp(1)}] THEM sms: ok`;
  assert.ok(await humanHasThread({ store, locationId: "LOC", contactId: "c1", transcript: typed, minutes: 30 }), "a text a person typed still holds the bot");
});

import { isTurnkeyReply, theirLatestWords } from "./reply-agent.js";

test("'No, it's not turnkey, but it's all cosmetic' is a house that needs work, not a turnkey one", () => {
  assert.equal(isTurnkeyReply("No, it's not turnkey, but it's all cosmetic. It's a really nice house. It was custom built but never maintained built in nineteen ninety"), false);
  assert.equal(isTurnkeyReply("not turn key at all"), false);
  assert.equal(isTurnkeyReply("It isn't move-in ready"), false);
  assert.equal(isTurnkeyReply("far from turnkey"), false);
  assert.equal(isTurnkeyReply("nothing has been renovated"), false);
  assert.equal(isTurnkeyReply("it's cosmetic, never maintained"), false);
  assert.equal(isTurnkeyReply("This one is pretty turnkey with tenants in place"), true);
  assert.equal(isTurnkeyReply("Its turnkey, no work needed"), true);
  assert.equal(isTurnkeyReply("Not much to do, it was fully renovated last year"), true, "a 'not' about something else doesn't undo it");
});

// Ryan Bowen, 13814 214th St E (2026-10-05): "certainly not a fix n flip"
// was not read as the agent saying it isn't what we buy.
const RYAN_1 = "It's a move in ready that could use minor updates but certainly not a fix n flip. With some high end finish work, it could be a $1M+ house though ...";
test("'move in ready… certainly not a fix n flip' is the agent telling us it isn't what we buy", () => {
  assert.equal(isTurnkeyReply(RYAN_1), true);
  assert.equal(isTurnkeyReply("Not a fixer"), true);
  assert.equal(isTurnkeyReply("it's not a flip"), true);
  assert.equal(isTurnkeyReply("Not a project, it's turnkey"), true);
  assert.equal(isTurnkeyReply("Not a flip, but it does need work"), false, "it still needs work");
  assert.equal(isTurnkeyReply("not a big project, mostly cosmetic"), false);
});

test("their words since our last text read as one answer", () => {
  const transcript = [
    "[2026-10-05 20:13] US SMS: Hey Ryan, noticed your listing. Is that one a bit of a project?",
    `[2026-10-05 22:24] THEM SMS: ${RYAN_1}`,
    "[2026-10-05 22:24] THEM SMS: You should come take a look!",
  ].join("\n");
  const words = theirLatestWords(transcript, "You should come take a look!");
  assert.match(words, /not a fix n flip/);
  assert.equal(words.split("\n").length, 2, "this message isn't counted twice");
  assert.equal(theirLatestWords(`${transcript}\n[2026-10-05 22:27] US SMS: Appreciate that.`, "Thanks"), "Thanks", "after our reply, only what's new");
});

test("a showing on a house the agent says isn't a flip gets no underwrite, and the reply says what we buy", async () => {
  _resetJobs();
  const base = ghlStubFor(["agent"]);
  const t0 = Date.now();
  const client = { call: async (p, o = {}) => {
    if (p.startsWith("/conversations/search")) return { conversations: [{ id: "cv1" }] };
    if (p.startsWith("/conversations/cv1/messages")) return { messages: { messages: [
      { messageType: "TYPE_SMS", direction: "outbound", dateAdded: new Date(t0 - 3 * 3600000).toISOString(), body: "Hey Ryan, noticed your listing at 13814 214th St E. Is that one a bit of a project?" },
      { messageType: "TYPE_SMS", direction: "inbound", dateAdded: new Date(t0 - 120000).toISOString(), body: RYAN_1 },
      { messageType: "TYPE_SMS", direction: "inbound", dateAdded: new Date(t0 - 60000).toISOString(), body: "You should come take a look!" },
    ], nextPage: false } };
    return base.client.call(p, o);
  } };
  const store = fakeStore();
  const uw = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "You should come take a look!",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "wants_walkthrough", confidence: "high", needsHuman: true, propertyAddress: "13814 214th St E, Graham, WA 98338",
        reply: "Thanks Ryan, when works for you?" }),
      startUnderwrite: async (args) => { uw.push(args); return { job: { id: "uw-11" } }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(uw.length, 0, "no credits on a house we won't buy");
  assert.equal(d.intent, "investor_open");
  assert.doesNotMatch(d.reply, /run the numbers/);
  assert.match(d.reply, /need real work/);
  assert.equal((d.actions || []).filter((a) => a.type === "start_underwrite").length, 0);
  // 2026-10-15: they opened the door, so the pass waits for Matt.
  assert.ok(d.flags.some((f) => /they offered a showing on 13814 214th St E — yours to book, call or pass/.test(f)), d.flags.join(" · "));
  assert.equal(d.autoSend.decided, false);
});

// Tier 1 is agents with a live house that needs work (Matt, 2026-10-07). The
// "subject moved" step ran the new-property rule whenever an address was in
// their words — so an agent who named the house AND said it wasn't a flip was
// tagged tier-1, enrolled in TIER 1, and their GHL card moved to Tier 1.
const tierOneActions = (actions = []) => actions.filter((a) =>
  (a.type === "add_tags" && (a.tags || []).some((t) => /^tier-1$/i.test(String(t))))
  || (a.type === "add_to_workflow" && /tier\s*1\b/i.test(String(a.workflowName || ""))));

test("an agent who names the house and says it isn't a flip is not tagged Tier 1 or put in the TIER 1 workflow", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const message = "13814 214th St E is move in ready, certainly not a fix n flip. Come take a look!";
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true, message,
    deps: {
      draft: async () => ({ ...DRAFT, intent: "new_property", confidence: "high", needsHuman: false,
        propertyAddress: "13814 214th St E, Graham, WA 98338", reply: "Thanks, appreciate it." }),
      startUnderwrite: async () => { throw new Error("no underwrite on a house that isn't a flip"); },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.deepEqual(tierOneActions(d.actions).map((a) => a.type), [], "no tier-1 tag and no TIER 1 workflow");
});

test("an agent pitching a house we passed on again isn't moved back to Tier 1", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const A = "4430 Sunnyside Blvd, Marysville, WA 98270";
  store.listOffers = async () => [{ id: "o-passed", locationId: "LOC", contactId: "c1", address: A, cashAmount: 230000,
    status: "we_passed", createdAt: iso(5 * 86400000), updatedAt: iso(2 * 86400000), sends: [{ ts: iso(5 * 86400000) }] }];
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "4430 Sunnyside still needs a full gut, seller is motivated. Want to take another look?",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "deal_available", confidence: "high", needsHuman: false,
        propertyAddress: A, reply: "Thanks for thinking of us." }),
      startUnderwrite: async () => ({ job: { id: "uw-1" } }),
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  const t1 = tierOneActions(d.actions);
  assert.ok(t1.every((a) => a.status === "skipped"), `tier-1 actions stay off: ${JSON.stringify(t1.map((a) => [a.type, a.status]))}`);
  assert.ok(t1.every((a) => /we passed on this house/.test(a.detail || "")));
});

test("a house we passed on from Tier 1 with no offer row isn't moved back to Tier 1 either", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const A = "88 Elm St, Tacoma, WA 98405";
  await store.appendContactEvents("LOC", "c1", [{ type: "tier1_passed", party: "agent", at: iso(3 * 86400000), address: A, source: "tier_one" }]);
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "88 Elm St is still sitting, needs a roof and a kitchen",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "deal_available", confidence: "high", needsHuman: false,
        propertyAddress: A, reply: "Thanks for the heads up." }),
      startUnderwrite: async () => ({ job: { id: "uw-2" } }),
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  const t1 = tierOneActions(d.actions);
  assert.ok(t1.length === 0 || t1.every((a) => a.status === "skipped"), JSON.stringify(t1.map((a) => [a.type, a.status])));
});

test("an agent who mentions a new house with no address isn't put in TIER 1 until we have it — TIER 1 underwrote the house she'd ruled out", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "I have one that was being flipped. Almost done but the owner moved out of state and needs to sell",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "new_property", confidence: "high", needsHuman: false, propertyAddress: "", reply: "Got it, that could work. What's the address?" }),
      startUnderwrite: async () => { throw new Error("no underwrite without an address"); },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  const t1 = tierOneActions(d.actions);
  assert.ok(t1.length > 0 && t1.every((a) => a.status === "skipped"), JSON.stringify(t1.map((a) => [a.type, a.status])));
  assert.ok(t1.every((a) => /waiting for the address/.test(a.detail || "")));
});

/* ---------- the current offer and the paper (2026-09-25) ---------- */

// 13041 SE 208th St, Kent: five offer rows on one house, the thread at 400K
// since August. "Draw it up" was read as realm_yes, and the rule's
// send_offer went out on its own at 416,500 — a July row — with "let's do it".
test("the LOI is held when we texted 400K after the offer said 416,500", async () => {
  _resetJobs();
  const DAY = 86400000;
  const ago = (d) => new Date(Date.now() - d * DAY).toISOString();
  const A = "13041 Southeast 208th Street, Kent, Washington 98031";
  const offers = [
    { id: "july", locationId: "LOC", contactId: "c1", address: A, cashAmount: 416500, status: "countered", createdAt: ago(60), sends: [{ ts: ago(60) }] },
    { id: "aug", locationId: "LOC", contactId: "c1", address: A, cashAmount: 421556, status: "passed", createdAt: ago(50), sends: [{ ts: ago(50) }] },
    { id: "draft", locationId: "LOC", contactId: "c1", address: A, cashAmount: 402687, status: "draft", createdAt: ago(35) },
  ];
  const store = fakeStore();
  store.listOffers = async () => offers;
  store.getOffer = async (id) => offers.find((o) => o.id === id) || null;
  const client = {
    call: async (path, opts = {}) => {
      if (/^\/contacts\/c1$/.test(path) && !opts.method) return { contact: { id: "c1", firstName: "Sam", lastName: "Lee", tags: ["agent"] } };
      if (/^\/contacts\/c1$/.test(path)) return { contact: {} };
      if (path.endsWith("/customFields")) return { customFields: [] };
      if (path.endsWith("/notes") || path.endsWith("/tags")) return {};
      if (path.startsWith("/conversations/search")) return { conversations: [{ id: "cv1" }] };
      if (/^\/conversations\/cv1\/messages/.test(path)) {
        return { messages: [
          { id: "m1", dateAdded: ago(20), direction: "outbound", messageType: "TYPE_SMS", body: "Checking in, is the seller open to an offer at $400K" },
          { id: "m2", dateAdded: ago(1), direction: "outbound", messageType: "TYPE_SMS", body: "We're still at 400 as-is, cash, quick close." },
        ] };
      }
      if (path === "/conversations/messages") return { messageId: "m9" };
      if (path.includes("/workflow/")) return { succeeded: true };
      throw new Error(`unexpected ${path}`);
    },
  };
  const ai = STARTER_SAVED.conversationAi;
  const saved = { ...STARTER_SAVED, conversationAi: { ...ai, parties: { ...ai.parties, agent: { ...ai.parties.agent,
    autoSend: { enabled: true, intents: ["realm_yes"] },
    intentRules: { ...ai.parties.agent.intentRules,
      realm_yes: { mode: "auto", actions: [{ type: "mark_offer_realm_yes" }, { type: "send_offer" }] } } } } } };
  const sends = [];
  const held = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved, store, contactId: "c1", message: "We should draw it up; she might sign it.", sendsEnabled: true,
    deps: {
      draft: async () => ({ ...DRAFT, intent: "realm_yes", reply: "Let's do it. Can you write it up on NWMLS forms for me to sign?", propertyAddress: "13041 SE 208th St" }),
      sendOfferDocs: async (args) => { sends.push(args); return { ok: true, address: A, channels: ["sms"] }; },
      setOfferRealm: async () => ({ ok: true, address: A, answer: "yes" }),
      markPaperHeld: async (args) => { held.push(args); return { ok: true }; },
      raiseOfferHeat: async () => { throw new Error("no heat while the paper is held"); },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(sends.length, 0, "no paper went");
  assert.equal(d.autoSend.decided, false);
  assert.match(d.autoSend.reason, /we texted 400K .* after this offer's \$421,556/);
  assert.equal(d.paperHold.offerId, "aug", "the current offer is the one we last sent, not the July row");
  assert.equal(d.paperHold.amount, 400000);
  assert.deepEqual(d.actions.filter((x) => ["send_offer", "mark_offer_realm_yes"].includes(x.type)).map((x) => [x.type, x.mode, x.status]).sort(),
    [["mark_offer_realm_yes", "ask", "pending"], ["send_offer", "ask", "pending"]]);
  assert.equal(held[0].offerId, "aug");
});

test("the audit never releases a paper hold as a holding reply", async () => {
  const { releaseForAudit } = await import("./reply-agent.js");
  const auto = { send: false, code: "stale_number", reason: "needs a person: we texted 400K" };
  const out = releaseForAudit({ auto, gate: { ok: true }, draft: { intent: "realm_yes", reply: "Let's do it." }, deps: { releaseHeld: true } });
  assert.equal(out.send, false);
});

test("a blast text quotes the deal's price when it sends, not the price when it was queued, and carries the buyer's own package link", async () => {
  // 7034 S K St, 2026-09-28: promoted with the default 30k fee, the blast
  // queued at contract + 30k, the fee was set to 11k two minutes later, and
  // fifteen buyers were texted 349k on a 329k deal.
  const queued = "Hey Alex, new one in Tacoma: 7034 South K Street, moderate rehab. Buyer price 349k, ARV around 499k, rehab about 45k. Interested?";
  const open = { ...openDraft(), status: "scheduled", party: "investor", intent: "blast_open", contactName: "Alex Buyer", inbound: "", reply: queued,
    outbound: { kind: "blast_open", offerId: "o1", address: "7034 South K Street, Tacoma, Washington 98408", label: "dispo-7034-south-k-street", note: "Big lot, ADU upside" },
    propertyAddress: "7034 South K Street, Tacoma, Washington 98408" };
  const store = fakeStore([open]);
  store.getOffer = async () => ({ id: "o1", locationId: "LOC", address: "7034 South K Street, Tacoma, Washington 98408",
    calc: { inputs: { arv: 499000, repairs: 45000 } }, deal: { stage: "under_contract", contractPrice: 318000, assignmentFee: 11000 } });
  store.getOfferSettings = async () => ({ wholesaleFee: 30000 });
  store.listDatarooms = async () => [{ id: "r1", locationId: "LOC", offerId: "o1", status: "active", kind: "deal", snapshot: {} }];
  const invites = [];
  store.createDataroomInvite = async (doc) => { const row = { ...doc, id: `i${invites.length + 1}`, status: "active" }; invites.push(row); return row; };
  store.getDataroomInvite = async (id) => invites.find((i) => i.id === id) || null;
  store.updateDataroomInvite = async (id, patch) => Object.assign(invites.find((i) => i.id === id), patch);
  store.logDataroomEvent = async () => {};
  // A buyer who has written back: the link goes (a cold one's would wait for
  // you — the carrier backstop, 2026-10-15).
  store.getInvestor = async () => ({ contactId: "c1", doc: { lastRepliedAt: "2026-09-20T00:00:00Z" } });
  const calls = [];
  const client = { call: async (path, opts) => { calls.push([path, opts]); return { messageId: "m1" }; } };

  await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true, auto: true, readThread: async () => "", dataroomBaseUrl: "https://deals.example" });

  const sms = calls.find(([p]) => p === "/conversations/messages")[1].body.message;
  assert.match(sms, /Buyer price 329k/, sms);
  assert.doesNotMatch(sms, /349k/);
  assert.match(sms, /https:\/\/deals\.example\/d\/\S+$/, "their own link, at the end");
  assert.match(sms, /Big lot, ADU upside\./, "the operator's line for this blast survives the rewrite");
  assert.equal(invites.length, 1);
  assert.equal(invites[0].contactId, "c1");
  assert.ok(invites[0].sentAt, "the invite is marked sent");
  const d = await store.getReplyDraft("d1");
  assert.equal(d.sentText, sms);
  assert.equal(d.edited, false, "the machine's own refresh is not a person's edit");

  // A person who rewrote the text is a person deciding: theirs goes as written.
  const store2 = fakeStore([{ ...open, status: "draft" }]);
  Object.assign(store2, { getOffer: store.getOffer, getOfferSettings: store.getOfferSettings, listDatarooms: store.listDatarooms, createDataroomInvite: store.createDataroomInvite });
  const calls2 = [];
  const client2 = { call: async (path, opts) => { calls2.push([path, opts]); return { messageId: "m2" }; } };
  await sendReplyDraft({ client: client2, store: store2, locationId: "LOC", draftId: "d1", text: "Alex, call me about K St.", live: true, dataroomBaseUrl: "https://deals.example" });
  assert.equal(calls2.find(([p]) => p === "/conversations/messages")[1].body.message, "Alex, call me about K St.");
});

test("a deal emailed to a buyer with no phone goes with its own subject, not as a reply, and the send says it was an email", async () => {
  // 1510 Maple Lane (2026-10-01): the mobile home buyers are mostly email
  // only. An emailed deal used to be impossible; a reply email's "Re: <address>"
  // would read as an answer to something they never sent.
  const open = { ...openDraft(), status: "draft", channel: "email", party: "investor", intent: "blast_open", contactName: "Gizelle P", inbound: "",
    reply: "Hey Gizelle — found you through the WA real estate Facebook group. Got 1510 Maple Lane in Kent under contract — mobile home in a park. Buyer price 101k. Want the details?",
    outbound: { kind: "blast_open", offerId: "o9", address: "1510 Maple Lane, Kent, Washington 98030", label: "dispo-1510-maple-lane",
      intro: "found you through the WA real estate Facebook group", subject: "Mobile home in a park, Kent: under contract, 101k" },
    propertyAddress: "1510 Maple Lane, Kent, Washington 98030" };
  const store = fakeStore([open]);
  store.getOffer = async () => ({ id: "o9", locationId: "LOC", address: "1510 Maple Lane, Kent, Washington 98030",
    asset: { type: "manufactured", land: "park", by: "you" }, calc: { inputs: { arv: 165000, repairs: 40000 } },
    deal: { stage: "under_contract", contractPrice: 71075, assignmentFee: 5000 } });
  store.getOfferSettings = async () => ({});
  store.listDatarooms = async () => [];
  const events = [];
  store.insertContactEvent = async (e) => { events.push(e); return { inserted: true }; };
  const calls = [];
  const client = { call: async (path, opts) => { calls.push([path, opts]); return { messageId: "m9" }; } };

  await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true });

  const body = calls.find(([p, o]) => p === "/conversations/messages" && o?.body?.type === "Email")?.[1]?.body;
  assert.ok(body, "it went as an email");
  assert.equal(body.subject, "Mobile home in a park, Kent: under contract, 76k", "the price as it stands when it sends");
  assert.match(body.html, /found you through the WA real estate Facebook group\. Got 1510 Maple Lane in Kent under contract: mobile home in a park/);
  assert.match(body.html, /Buyer price 76k/);
});

// Matt, 2026-09-29: the goal of every buyer text is a time they'll walk the
// house. "Can I see it Saturday?" on a deal we hold used to get a GHL note
// and no reply at all (wants_walkthrough is notify-only); now the answer is
// filed on the deal and a reply is written for Matt to send.
test("a buyer who wants to walk a house we have under contract gets a reply drafted for Matt, and their answer is filed on the deal", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["investor-active"]);
  const store = fakeStore();
  const walkDeal = { ...DEAL, deal: { ...DEAL.deal, investors: [{ contactId: "c1", name: "Sam Lee", status: "evaluating" }],
    showing: { windows: [{ start: "2026-09-05T17:00:00Z", end: "2026-09-05T19:00:00Z" }], access: { mode: "agent" } } } };
  store.listDeals = async () => [walkDeal];
  const filed = [];
  let seen;
  const { job } = await startReply({
    client, locationId: "LOC", saved: AUTO_SAVED, store, contactId: "c1", message: "yeah I can make saturday",
    deps: {
      now: () => NOW,
      recordShowingRsvp: async (x) => { filed.push(x); return { ok: true }; },
      draft: async (args) => { seen = args; return { ...INVESTOR_DRAFT, intent: "wants_walkthrough", walkthrough: "coming", needsHuman: true,
        reply: "Great, I'll put you down for Saturday and send the details.", summary: "Coming to the Saturday walkthrough." }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.match(seen.context.text, /walkthrough window: Sat Sep 5, 10am-12pm/);
  assert.match(seen.context.text, /listing agent lets buyers in/);
  assert.deepEqual(filed, [{ offerId: "o1", contactId: "c1", name: "Sam Lee", status: "coming" }]);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.status, "draft", "a confirmed time is a person's to send");
  assert.equal(d.reply, "Great, I'll put you down for Saturday and send the details.");
  assert.equal(d.walkthrough, "coming");
});

test("a walkthrough ask with no deal under contract behind it is still just a heads-up", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["investor-active"]);
  const store = fakeStore();
  store.listDeals = async () => [];
  const filed = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "can I see it?",
    deps: { recordShowingRsvp: async (x) => { filed.push(x); return { ok: true }; },
      draft: async () => ({ ...INVESTOR_DRAFT, intent: "wants_walkthrough", walkthrough: "interested" }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(filed.length, 0);
  assert.equal((await store.getReplyDraft(job.draftId)).status, "handled");
});

// Rajesh Kasturi, 2026-09-29, 3511 NE 153rd St: "Sounds good, it's open
// right now." went out on its own. The bot meant the deal was available; a
// buyer reads that the house is open to walk into. We never know that unless
// the deal says so, and "open" is never the word for a deal (Matt).
test("a buyer is never told a house is open, and only told it's vacant when the deal says it is", () => {
  const inv = (reply, extra = {}) => evaluateReplyGates({ draft: { intent: "interested", confidence: "high", needsHuman: false, reply }, party: "investor", inboundMessage: "Will check", ...extra });
  const rajesh = inv("Sounds good, it's open right now. Let me know what you think on the numbers.");
  assert.equal(rajesh.ok, false);
  assert.match(rajesh.flags.join(" · "), /says "it's open"/);
  assert.equal(inv("Yep, still open. Want me to send the package over?").ok, false);
  assert.equal(inv("It's vacant, go by any time.").ok, false);
  assert.equal(inv("It's vacant, walkthrough is Sat Oct 3.", { vacantOk: true }).ok, true);
  assert.equal(inv("The lockbox code is 1234.", { vacantOk: true }).ok, false);
  // The words are fine when they aren't about the house.
  assert.equal(inv("Still available. Are you open to heavy rehab?").ok, true);
  assert.equal(inv("Open to something older?").ok, true);
  // Not the house, but a call we'd owe (Matt, 2026-11-10): held for that.
  assert.match(inv("Open to a call later?").flags.join(" · "), /promises, asks for or sets a time for a call/);
});

// 3511 NE 153rd St, 2026-09-29: buyers were told "heavy rehab" and nobody had
// put that on the deal. The bot describes a house in the deal's own words and
// numbers, or the buyer's — never one it reaches for.
test("a buyer text that calls the house a gut job is held when the deal never said so", () => {
  const inv = (reply, extra = {}) => evaluateReplyGates({ draft: { intent: "interested", confidence: "high", needsHuman: false, reply }, party: "investor", inboundMessage: "what's it need?", allowedAmounts: [200000], ...extra });
  const held = (reply, extra) => inv(reply, extra).flags.some((f) => /calls the house/.test(f));
  const g = inv("Honestly it's a gut job, but the numbers work. Want the package?");
  assert.equal(g.ok, false);
  assert.match(g.flags.join(" · "), /calls the house "gut job" — the deal doesn't say that/);
  assert.equal(held("Heavy rehab on this one, rehab about 200k."), true);
  // About the buyer, not a house.
  assert.equal(held("Are you open to heavy rehab, or more cosmetic stuff?"), false);
  assert.equal(held("Rehab is about 200k, want the package?"), false);
  assert.equal(held("Let me clean up the numbers and send the package."), false, "a verb, not the house");
  assert.equal(held("It's a big cleanup, but rehab is about 200k."), true);
  // The buyer's buy box, which the pulse is told to confirm, is not a house.
  for (const ok of ["I've got you down as SFR, heavy rehab, Tacoma. Still right?", "Still doing cosmetic flips in Pierce?",
    "Anything that needs work in Pierce?", "If I find a great deal in Tacoma I'll send it your way."]) {
    assert.equal(held(ok), false, ok);
  }
  // An agent's thread is not this rule's business.
  assert.equal(evaluateReplyGates({ draft: { intent: "question", confidence: "high", needsHuman: false, reply: "Looks like a gut job from the photos." }, party: "agent", inboundMessage: "thoughts?" }).flags.some((f) => /calls the house/.test(f)), false);
});

test("the deal's own words pass, and so do the buyer's", async () => {
  const held = (reply, houseWords) => evaluateReplyGates({ draft: { intent: "interested", confidence: "high", needsHuman: false, reply }, party: "investor", inboundMessage: "x", allowedAmounts: [200000], houseWords })
    .flags.some((f) => /calls the house/.test(f));
  assert.equal(held("Yes, it's a heavy rehab, rehab about 200k.", ""), true);
  assert.equal(held("Yes, it's a heavy rehab, rehab about 200k.", "heavy rehab"), false);
  assert.equal(held("It's ugly and needs a big cleanup, priced for it.", "Ugly house with lots of cleanup work"), false);
  // Our own old text is not a licence: only the deal and their lines count.
  const words = houseWordsFor({ linked: [{ address: "3511 NE 153rd St", rehabLevel: "", ownWords: "" }] },
    "[2026-09-29 15:59] US sms: got 3511 under contract, heavy rehab.\n[2026-09-30 10:00] THEM sms: looks like a teardown honestly");
  assert.doesNotMatch(words, /heavy/);
  assert.match(words, /teardown/);
  assert.equal(held("Could be a teardown, the lot is the value.", words), false);

  // End to end: the deal line tells the model the level Matt picked, and the
  // bot may say it.
  _resetJobs();
  const { client } = ghlStubFor(["investor-active"]);
  const store = fakeStore();
  store.listDeals = async () => [{ ...DEAL, snapshot: { rehab: { bucket: "heavy", bucketAmount: "40000" } }, deal: { ...DEAL.deal, investors: [{ contactId: "c1", name: "Sam Lee", status: "evaluating" }] } }];
  let seen;
  const { job } = await startReply({
    client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "how much work is it?",
    deps: { draft: async (args) => { seen = args; return { ...INVESTOR_DRAFT, intent: "question", reply: "Heavy rehab, rehab about 40k on our numbers.", propertyAddress: "2010 NE 54th St" }; } },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.match(seen.context.text, /in our words: heavy rehab/);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.flags.some((f) => /calls the house/.test(f)), false, d.flags.join(" · "));
});

test("the buyer bot is told whether anyone lives there and how to get in, and 'vacant' passes only on a deal recorded vacant", async () => {
  for (const [access, expectOk] of [[{ occupancy: "vacant", method: "lockbox" }, true], [null, false]]) {
    _resetJobs();
    const { client } = ghlStubFor(["investor-active"]);
    const store = fakeStore();
    store.listDeals = async () => [{ ...DEAL, deal: { ...DEAL.deal, investors: [{ contactId: "c1", name: "Sam Lee", status: "evaluating" }], ...(access ? { access } : {}) } }];
    let seen;
    const { job } = await startReply({
      client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "anyone living there?",
      deps: { draft: async (args) => { seen = args; return { ...INVESTOR_DRAFT, intent: "question", reply: "It's vacant, and the walkthrough time is coming.", propertyAddress: "2010 NE 54th St" }; } },
    });
    await settle();
    assert.equal(job.status, "done", job.error);
    assert.match(seen.context.text, access ? /occupancy: vacant/ : /occupancy: not recorded/);
    const d = await store.getReplyDraft(job.draftId);
    assert.equal(d.flags.some((f) => /access record/.test(f)), !expectOk, d.flags.join(" · "));
  }
});

// 336 SW 15th St, Chehalis (2026-09-25). One agent, two listings in play.
const CHEHALIS = "336 SW 15th St, Chehalis, WA 98532";
const RHOBINA = "1213 Rhobina St, Centralia, WA 98531";
const withMessages = (base, messages) => ({
  ...base,
  call: async (path, opts = {}) => {
    if (path.startsWith("/conversations/search")) return { conversations: [{ id: "cv1" }] };
    if (path.startsWith("/conversations/cv1/messages")) return { messages: { messages: messages.map((m, i) => ({ id: `m${i}`, messageType: "TYPE_SMS", ...m })) } };
    return base.call(path, opts);
  },
});
const hoursAgo = (h) => new Date(Date.now() - h * 3600000).toISOString();

test("no number floats by itself on a house the agent said is not a project", async () => {
  _resetJobs();
  const client = withMessages(ghlStubFor(["agent"]).client, []);
  const walker = { id: "o-810", address: "2027 SE Walker Park Rd, Shelton, WA 98584", contactId: "c1", cashAmount: 810000, status: "new", createdAt: new Date().toISOString(),
    autoUnderwrite: { passed: true, compsUsedCount: 4 } };
  const store = fakeStore();
  store.listOffers = async () => [walker];
  await store.appendContactEvents("LOC", "c1", [{ type: "property_details", party: "agent", at: hoursAgo(20), address: walker.address, source: "conversation",
    data: { condition: "great home, large sq ft, waterfront with dock", workNeeded: "none, not a project" } }]);
  let drafted = false;
  const r = await startProactive({
    client, locationId: "LOC", saved: PRICING_ON, store, contactId: "c1", kind: "realm_check", offer: walker, sendsEnabled: true,
    deps: { draft: async () => { drafted = true; return { ...DRAFT, intent: "realm_check", reply: "We'd land in the 760s to 810." }; } },
  });
  assert.equal(r.job, null);
  assert.match(r.skipped, /isn't a project/);
  assert.equal(drafted, false);
});

test("a re-underwrite above the number we already texted on the house is not floated to the agent", async () => {
  _resetJobs();
  const client = withMessages(ghlStubFor(["agent"]).client, [
    { direction: "outbound", dateAdded: hoursAgo(5), body: "On 336 SW 15th we'd likely land around 185k as-is with a quick close. Is that in the realm for the seller?" },
    { direction: "inbound", dateAdded: hoursAgo(1), body: "He said they painted inside and put new floors in." },
  ]);
  const regun = { id: "o-192", address: CHEHALIS, contactId: "c1", cashAmount: 192250, status: "new", createdAt: new Date().toISOString(),
    autoUnderwrite: { passed: true, compsUsedCount: 4 } };
  const store = withTheirTake(fakeStore());
  store.listOffers = async () => [regun];
  let drafted = false;
  const r = await startProactive({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", kind: "realm_check", offer: regun, sendsEnabled: true,
    deps: { draft: async () => { drafted = true; return { ...DRAFT, intent: "realm_check", reply: "Update: we can go around 192k on 336 SW 15th." }; } },
  });
  assert.equal(r.job, null);
  assert.match(r.skipped, /last texted 185K .* 192K — the machine never raises our own number/);
  assert.equal(r.raise.amount, 185000);
  assert.equal(drafted, false);

  // A person pressing Float has decided to go up.
  _resetJobs();
  const pressed = await startProactive({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", kind: "realm_check", offer: regun, sendsEnabled: true, personAsked: true,
    deps: { draft: async () => ({ ...DRAFT, intent: "realm_check", reply: "We can go around 192k on 336 SW 15th." }) },
  });
  assert.equal(pressed.skipped, null);
  assert.ok(pressed.job);
  await settle();
});

test("the hot push asked the agent to write up one house at the number we quoted on her other listing", async () => {
  _resetJobs();
  const client = withMessages(ghlStubFor(["agent"]).client, [
    { direction: "outbound", dateAdded: hoursAgo(70), body: "On 336 SW 15th we'd likely land around 185k as-is with a quick close." },
    { direction: "outbound", dateAdded: hoursAgo(69), body: "On 1213 Rhobina we can likely do around 173k as-is with a quick close." },
  ]);
  const hot = { id: "o-185", address: CHEHALIS, contactId: "c1", cashAmount: 185500, status: "new", createdAt: hoursAgo(71),
    hot: { at: hoursAgo(60), by: "operator" } };
  const other = { id: "o-173", address: RHOBINA, contactId: "c1", cashAmount: 173000, status: "new", createdAt: hoursAgo(70) };
  const store = fakeStore();
  store.listOffers = async () => [hot, other];
  const saved = structuredClone(STARTER_SAVED);
  saved.conversationAi.parties.agent.followUp = { ...(saved.conversationAi.parties.agent.followUp || {}), enabled: true,
    ladders: { ...(saved.conversationAi.parties.agent.followUp?.ladders || {}), hot_push: { enabled: true, steps: [1, 3] } } };
  saved.conversationAi.parties.agent.autoSend = { enabled: true, intents: ["hot_push"] };
  const { job } = await startProactive({
    client, locationId: "LOC", saved, store, contactId: "c1", kind: "hot_push", offer: hot, subject: { address: CHEHALIS, step: 1, steps: [1, 3] }, sendsEnabled: true,
    deps: { draft: async () => ({ ...DRAFT, intent: "hot_push", reply: "On 336 SW 15th, any chance you can write it up on NWMLS forms at 173k and send it over for me to sign?" }), now: () => Date.now(), random: () => 0 },
  });
  assert.ok(job, "started");
  await settle();
  // Written again told why, and dropped when it still names the other house's number.
  assert.equal(job.status, "held", job.error);
  assert.match(job.heldReason, /\$173,000, which is not in the offer book/);
  assert.equal(job.draftId, null, "nothing scheduled, nothing waiting");
});

// Gina Hasson, 2026-09-29: the outreach workflow's 14-day follow-up ("reached
// out a couple weeks back… the uglier the better") went at 18:09, she answered
// at 18:10, and the bot stood down: "you replied to them 2 minutes ago". The
// template matched neither phrase the guard knew. GHL says who sent a text —
// a workflow's carries source "workflow" and no userId — so that decides, not
// the wording of whichever template it was.
test("an agent who answers a workflow text the guard has never seen still gets an answer, not silence", async () => {
  const now = Date.parse("2026-09-29T18:11:00Z");
  const transcript = "[2026-09-29 18:09] US sms: Hi Gina reached out a couple weeks back about one of your listings... Anything like that on your end?\n[2026-09-29 18:10] THEM sms: No, nothing right now";
  const clientWith = (msg) => ({ call: async (path) => {
    if (path.startsWith("/conversations/search")) return { conversations: [{ id: "cv1" }] };
    if (path.startsWith("/conversations/cv1/messages")) return { messages: { messages: [
      { direction: "inbound", dateAdded: "2026-09-29T18:10:51Z", body: "No, nothing right now" },
      { direction: "outbound", dateAdded: "2026-09-29T18:09:31Z", body: "Hi Gina reached out a couple weeks back about one of your listings... Anything like that on your end?", ...msg },
    ] } };
    throw new Error(`unexpected ${path}`);
  } });
  const store = fakeStore();
  assert.equal(await humanHasThread({ store, client: clientWith({ source: "workflow" }), locationId: "LOC", contactId: "c1", transcript, minutes: 30, now }), null);
  assert.equal(await humanHasThread({ store, client: clientWith({ source: "bulk_actions" }), locationId: "LOC", contactId: "c1", transcript, minutes: 30, now }), null);
  assert.ok(await humanHasThread({ store, client: clientWith({ source: "app", userId: "u1" }), locationId: "LOC", contactId: "c1", transcript, minutes: 30, now }), "a text Matt typed in GHL still holds the bot");
  // GHL unreachable: fall back to holding, the careful way.
  assert.ok(await humanHasThread({ store, client: deadClient, locationId: "LOC", contactId: "c1", transcript, minutes: 30, now }));
});

// James Knopf, 2026-09-29, 3511 NE 153rd St: "Is it possible to pop by after
// 5:00 one night this week?" A walkthrough ask is notify-only, and the
// notice returned before the playbook ran — so he was never put on the deal,
// while the "maybe"s were. Wanting to walk it or buy it is the warmest
// interest there is; it lands him on the deal whatever the reply does.
test("a buyer who asks to walk a house is put on the deal even when the reply is just a heads-up", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["investor-active"]);
  const store = fakeStore();
  store.listDeals = async () => [];
  const linked = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "Looks like a fun one... possible to pop by after 5 one night this week?",
    deps: { linkDealInterest: async (x) => { linked.push(x); return { ok: true, linked: true }; },
      draft: async () => ({ ...INVESTOR_DRAFT, intent: "wants_walkthrough", propertyAddress: "2010 NE 54th St" }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.deepEqual(linked, [{ contactId: "c1", addressHint: "2010 NE 54th St", status: "evaluating", reason: null, revive: true, withinDays: 0,
    said: "Looks like a fun one... possible to pop by after 5 one night this week?" }]);
  assert.equal((await store.getReplyDraft(job.draftId)).status, "handled");
});

/* ---------- any reply about a deal goes on the deal (2026-10-01) ---------- */

// Kenneth Patton, 1510 Maple Lane: "Is there a land lease?", "Is it a 3/2
// 1440?", "You have pics?" — and he was on no deal. A question never linked
// a buyer, and while Matt was answering him the bot read nothing at all.
test("which replies go on a deal, and as what", async () => {
  const { dealReplyFiling, heldDealReplyFiling, DEAL_REPLY_DAYS } = await import("./reply-agent.js");
  const pitched = [{ address: "1510 Maple Lane, Kent, Washington 98030", offerId: "mh", stage: "under_contract", blasted: true }];
  assert.deepEqual(dealReplyFiling({ intent: "question", linkedDeals: pitched }),
    { status: "evaluating", reason: null, revive: false, withinDays: DEAL_REPLY_DAYS });
  assert.equal(dealReplyFiling({ intent: "question", linkedDeals: [] }), null, "a question about nothing we sent them is not about a deal");
  assert.equal(dealReplyFiling({ intent: "price_pushback", propertyAddress: "1510 Maple Lane" }).status, "evaluating");
  assert.deepEqual(dealReplyFiling({ intent: "passing", passReason: { code: "area", note: "too far south" }, linkedDeals: pitched }),
    { status: "passed", reason: { code: "area", note: "too far south" }, revive: false, withinDays: DEAL_REPLY_DAYS });
  assert.equal(dealReplyFiling({ intent: "wants_to_buy" }).revive, true, "walk it / buy it links from anyone, as before");
  for (const intent of ["looking_for_deals", "buybox_update", "small_talk", "status_check", "opt_out", "other"]) {
    assert.equal(dealReplyFiling({ intent, linkedDeals: pitched }), null, intent);
  }

  assert.equal(heldDealReplyFiling("Is there a land lease?", pitched).status, "evaluating");
  assert.equal(heldDealReplyFiling("Is there a land lease?", pitched).addOnly, true, "never changes someone already on it");
  assert.equal(heldDealReplyFiling("Shoot. Too far south for me.", pitched).status, "passed");
  assert.equal(heldDealReplyFiling("No. I've seen this one, better as a teardown", pitched).status, "passed");
  assert.equal(heldDealReplyFiling("Liked “Good, that opens it up.”", pitched), null);
  assert.equal(heldDealReplyFiling("ok", pitched), null);
  assert.equal(heldDealReplyFiling("Is there a land lease?", []), null, "nothing was sent to them");
});

const MAPLE = { id: "mh", address: "1510 Maple Lane, Kent, Washington 98030", cashAmount: 71075,
  calc: { inputs: { arv: 165000, repairs: 40000 } },
  deal: { stage: "under_contract", contractPrice: 71075, assignmentFee: 5000, investors: [] } };

test("a buyer's question about a deal they were sent puts them on it, and a pass is filed as a pass", async () => {
  for (const [message, draft, want] of [
    ["Is there a land lease?", { intent: "question", propertyAddress: "" }, { status: "evaluating", reason: null }],
    ["Shoot. Too far south for me.", { intent: "passing", propertyAddress: "", passReason: { code: "area", note: "too far south" } }, { status: "passed", reason: { code: "area", note: "too far south" } }],
  ]) {
    _resetJobs();
    const { client } = ghlStubFor(["investor", "dispo-1510-maple-lane"]);
    const store = fakeStore();
    store.listDeals = async () => [MAPLE];
    const linked = [];
    const { job } = await startReply({
      client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message,
      deps: { linkDealInterest: async (x) => { linked.push(x); return { ok: true, linked: true, status: x.status }; },
        draft: async () => ({ ...INVESTOR_DRAFT, reply: "Good question, let me check.", ...draft }) },
    });
    await settle();
    assert.equal(job.status, "done", job.error);
    assert.equal(linked.length, 1, message);
    assert.deepEqual({ status: linked[0].status, reason: linked[0].reason, withinDays: linked[0].withinDays }, { ...want, withinDays: 14 });
  }
});

test("while Matt has the thread, a buyer's question still goes on the deal — and a tapback doesn't", async () => {
  const ago = (ms) => new Date(Date.now() - ms).toISOString();
  const threadClient = (inbound) => {
    const { client: base } = ghlStubFor(["investor", "dispo-1510-maple-lane"]);
    return { call: async (path, opts = {}) => {
      if (path.startsWith("/conversations/search")) return { conversations: [{ id: "cv1" }] };
      if (/^\/conversations\/cv1\/messages/.test(path)) {
        return { messages: [
          { id: "m1", dateAdded: ago(20 * 60000), direction: "outbound", messageType: "TYPE_SMS", body: "sorry typo its a manufactured home in a good park. Do you do mobile/manufactured?" },
          { id: "m2", dateAdded: ago(60000), direction: "inbound", messageType: "TYPE_SMS", body: inbound },
        ] };
      }
      return base.call(path, opts);
    } };
  };
  for (const [inbound, want] of [["Is there a land lease?", "evaluating"], ["Liked “sorry typo”", null]]) {
    _resetJobs();
    const store = fakeStore();
    store.listDeals = async () => [MAPLE];
    const linked = [];
    let drafted = 0;
    const { job } = await startReply({
      client: threadClient(inbound), locationId: "LOC", saved: SAVED, store, contactId: "c1", message: inbound,
      deps: { linkDealInterest: async (x) => { linked.push(x); return { ok: true, linked: true, status: x.status }; },
        draft: async () => { drafted++; return INVESTOR_DRAFT; } },
    });
    await settle();
    assert.equal(job.status, "held", job.error);
    assert.match(job.heldReason, /you have the thread/);
    assert.equal(drafted, 0, "still no model call");
    if (want) {
      assert.equal(linked.length, 1, inbound);
      assert.deepEqual({ status: linked[0].status, addOnly: linked[0].addOnly, revive: linked[0].revive }, { status: want, addOnly: true, revive: false });
      assert.equal(job.filedOnDeal.status, want);
    } else {
      assert.equal(linked.length, 0, "a tapback is not a reply about the deal");
    }
  }
});

test("a held reply says why in plain words, never 'a other'", async () => {
  const { personsCall } = await import("./reply-agent.js");
  assert.equal(personsCall("counter"), "a counter is a person's call");
  assert.equal(personsCall("other"), "a reply the bot couldn't place is a person's call");
  assert.equal(personsCall("opt_out"), "an opt out is a person's call");
});

/* ---------- one voice: a machine text never talks over a waiting reply (2026-09-29) ---------- */

// Until this, every text the machine started superseded whatever was in the
// outbox: a question held for a person left Today, and a canned check-in or
// float went out in its place.
const waitingReply = (over = {}) => ({ id: "r1", locationId: "LOC", contactId: "c1", status: "draft", channel: "sms",
  inbound: "Is 410 firm? The seller might do 440.", reply: "Let me check with my partner.", intent: "question",
  createdAt: iso(60_000), updatedAt: iso(60_000), ...over });
const REALM_REPLY = { ...DRAFT, intent: "realm_check", reply: "We'd land around 410k as-is. In the realm for your seller?" };

test("a float never talks over their text waiting on you — the held reply stays and nothing is drafted", async () => {
  _resetJobs();
  const store = withTheirTake(fakeStore([waitingReply()]));
  store.listOffers = async () => [LANDED];
  let drafted = false;
  const r = await startProactive({ client: deadClient, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", kind: "realm_check", offer: LANDED,
    deps: { draft: async () => { drafted = true; return REALM_REPLY; } } });
  assert.equal(r.job, null);
  assert.match(r.skipped, /their text is waiting on you/);
  assert.equal(r.blocked.draftId, "r1", "the caller can tell it was held, not refused");
  assert.equal(drafted, false, "nothing is spent on a text that can't go");
  assert.equal((await store.getReplyDraft("r1")).status, "draft", "their reply stays where you'll see it");
});

test("a machine text still replaces an older machine text nobody sent", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = withTheirTake(fakeStore([waitingReply({ id: "n1", inbound: "", intent: "offer_nudge", outbound: { kind: "offer_nudge", offerId: LANDED.id, address: LANDED.address } })]));
  store.listOffers = async () => [LANDED];
  const { job } = await startProactive({ client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", kind: "realm_check", offer: LANDED, deps: { draft: async () => REALM_REPLY } });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal((await store.getReplyDraft("n1")).status, "superseded");
  assert.equal((await store.getReplyDraft(job.draftId)).outbound.kind, "realm_check");
});

test("the re-quote that answers their numbers still replaces the reply it carries on from", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = withTheirTake(fakeStore([waitingReply()]));
  store.listOffers = async () => [LANDED];
  const { job } = await startProactive({ client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", kind: "realm_check", offer: LANDED, continues: "r1", deps: { draft: async () => REALM_REPLY } });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal((await store.getReplyDraft("r1")).status, "superseded");
});

test("a person pressing Float may replace the waiting reply", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = withTheirTake(fakeStore([waitingReply()]));
  store.listOffers = async () => [LANDED];
  const { job } = await startProactive({ client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", kind: "realm_check", offer: LANDED, personAsked: true, deps: { draft: async () => REALM_REPLY } });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal((await store.getReplyDraft("r1")).status, "superseded");
});

test("a float doesn't replace your hand-written check-in, your answer to their question, or a queued deal text", async () => {
  for (const [kind, word] of [["check_in", "check-in"], ["partner_answer", "answer"], ["blast_open", "deal text"], ["showing_ask", "walkthrough ask"]]) {
    _resetJobs();
    const store = withTheirTake(fakeStore([waitingReply({ id: "p1", inbound: "", intent: kind, outbound: { kind } })]));
    store.listOffers = async () => [LANDED];
    const r = await startProactive({ client: deadClient, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", kind: "realm_check", offer: LANDED });
    assert.match(r.skipped || "", new RegExp(`your ${word} to them is waiting in the outbox`), kind);
    assert.equal((await store.getReplyDraft("p1")).status, "draft", kind);
  }
});

test("a text that lands while the machine is writing wins — the machine's draft is never saved", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = withTheirTake(fakeStore());
  store.listOffers = async () => [LANDED];
  const { job } = await startProactive({ client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", kind: "realm_check", offer: LANDED,
    deps: { draft: async () => { await store.createReplyDraft(waitingReply({ id: undefined })); return REALM_REPLY; } } });
  await settle();
  assert.equal(job.status, "held");
  assert.match(job.heldReason, /their text is waiting on you/);
  assert.deepEqual([...store.rows.values()].map((d) => [d.status, Boolean(d.inbound)]), [["draft", true]], "only their reply is in the outbox");
});

/* ---------- a seller's yes is a price agreed (2026-09-29) ---------- */

// Until this, "the seller accepted" only tagged the agent and warmed the
// offer: nothing recorded the price as agreed, so the push to paper never
// started and the offer kept its weekly "any update?".
const yesDraft = (over = {}) => async () => ({ ...DRAFT, intent: "acceptance", confidence: "high", needsHuman: true, counterAmount: 0,
  reply: "Great news. Can you write it up on NWMLS forms for us to sign?", propertyAddress: "12 Elm St", ...over });

test("a seller's yes at our number is recorded as agreed, so the push to paper starts", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = negotiationStore(NEGOTIATION_OFFER);
  const agreed = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "Seller accepted your offer on 12 Elm! What's the next step?",
    deps: { draft: yesDraft(), markOfferAgreed: async (args) => { agreed.push(args); return { ok: true, address: NEGOTIATION_OFFER.address, amount: 300000 }; } },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.deepEqual(agreed.map((a) => a.offerId), ["o1"]);
  const d = await store.getReplyDraft(job.draftId);
  assert.ok(d.actions.some((x) => x.type === "mark_offer_agreed" && x.status === "done"), JSON.stringify(d.actions.map((x) => [x.type, x.status])));
});

test("a yes that names another number is a counter — nothing is agreed", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = negotiationStore(NEGOTIATION_OFFER);
  const agreed = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "Seller will accept at $340k on 12 Elm",
    deps: { draft: yesDraft(), markOfferAgreed: async (args) => { agreed.push(args); return { ok: true }; } },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(agreed.length, 0);
  const d = await store.getReplyDraft(job.draftId);
  assert.ok((d.warnings || []).some((w) => /wasn't recorded as agreed: they named \$340,000/.test(w)), JSON.stringify(d.warnings));
});

/* ---------- replies to people always have room (2026-09-29) ---------- */

import { REPLY_RESERVE_SHARE, REPLY_RESERVE_MIN, conversationConfig as configOf } from "./reply-agent.js";

// The cap counted machine texts but only ever stopped replies: a day of
// nudges and pulses could leave an agent's own text unanswered by evening.
test("machine-started texts stop short of the daily cap so a reply to a person always has room", async () => {
  _resetJobs();
  const cap = configOf(STARTER_SAVED).dailyCap;
  const reserve = Math.max(REPLY_RESERVE_MIN, Math.ceil(cap * REPLY_RESERVE_SHARE));
  const today = Array.from({ length: cap - reserve }, (_, i) => ({ id: `t${i}`, jobId: `ra-t${i}`, locationId: "LOC", contactId: `x${i}`, createdAt: iso(60_000), status: "sent" }));
  const store = withTheirTake(fakeStore(today));
  store.listOffers = async () => [LANDED];
  const r = await startProactive({ client: deadClient, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", kind: "realm_check", offer: LANDED });
  assert.equal(r.job, null);
  assert.match(r.skipped, new RegExp(`kept for people who text us \\(${cap - reserve} of ${cap}; the last ${reserve} are theirs\\)`));
  const reply = await startReply({ client: deadClient, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: "is it still available?" });
  assert.ok(reply.job, `a reply to a person still drafts: ${reply.skipped}`);
});

// A store that pages like Postgres: newest first, and `limit` is real.
const pagedStore = (rows) => ({ listReplyDrafts: async (_loc, { since = null, limit = 100 } = {}) =>
  rows.filter((d) => !since || d.createdAt >= since).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, limit) });

test("the cap counts every draft today, not the newest five hundred", async () => {
  _resetJobs();
  const noon = Date.parse("2026-09-29T19:00:00Z");
  const rows = Array.from({ length: 650 }, (_, i) => ({ id: `r${i}`, jobId: `ra-r${i}`, createdAt: new Date(noon - (i + 1) * 1000).toISOString() }));
  assert.equal(await countToday({ store: pagedStore(rows), locationId: "LOC", cap: 700, now: noon }), 650);
  // The band's own daily count: a release this morning still counts after a blast day's worth of drafts.
  const released = { id: "band", createdAt: new Date(noon - 700_000).toISOString(), exception: { passed: true, kind: "counter_band" } };
  assert.equal(await bandReleasesToday({ store: pagedStore([...rows, released]), locationId: "LOC", now: noon }), 1);
});

/* ---------- the agent check-in (2026-09-29) ---------- */

const AGENT_CHECKIN_SUBJECT = { reason: "general", segment: "engaged", address: "", listing: null, house: null };

// 2026-10-04: two check-ins said "assigning", failed the gate, and sat on
// the Desk for days. A machine text a gate catches is written once more,
// told what tripped it; if it still trips, it is dropped with a note.
test("an agent check-in that names any number never goes out: written again without it, or dropped", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  store.listOffers = async () => [LANDED];
  const { job } = await startProactive({ client, locationId: "LOC", saved: MODEL_CHECKIN_SAVED, store, contactId: "c1", kind: "agent_pulse", subject: AGENT_CHECKIN_SUBJECT, sendsEnabled: true,
    deps: { releaseHeld: true, releaseReason: "test", draft: async () => ({ ...DRAFT, reply: "Hey Dana, still around 410k on 12 Elm if the seller moves. Anything else coming up?" }) } });
  await settle();
  assert.equal(job.status, "held", "not even a number from the book rides on a check-in");
  assert.match(job.heldReason, /dropped, not sent/);
  assert.equal(job.draftId, null, "nothing waits on you");
  // Told what tripped it, the second draft is clean: that one goes.
  _resetJobs();
  const fixed = fakeStore();
  fixed.listOffers = async () => [LANDED];
  const asked = [];
  const { job: j2 } = await startProactive({ client, locationId: "LOC", saved: MODEL_CHECKIN_SAVED, store: fixed, contactId: "c1", kind: "agent_pulse", subject: AGENT_CHECKIN_SUBJECT, sendsEnabled: true,
    deps: { releaseHeld: true, releaseReason: "test", now: () => NOW, random: () => 0, draft: async (args) => { asked.push(args.outbound.fix || null); return { ...DRAFT,
      reply: asked.length === 1 ? "Hey Dana, still around 410k on 12 Elm if the seller moves. Anything else coming up?" : "Hey Dana, anything coming up that needs work?" }; } } });
  await settle();
  assert.equal(asked.length, 2);
  assert.ok(asked[1]?.length, "the second draft was told what tripped the first");
  assert.equal((await fixed.getReplyDraft(j2.draftId)).status, "scheduled");
});

// Matt, 2026-10-08: an agent got seven texts in a month asking whether 163rd
// had closed — the seller had taken another offer in August. A check-in on a
// passed house asks about other houses that need work; one that still names
// the old house is written again, told why, and dropped if it names it again.
test("a check-in on a passed house that asks whether it sold never goes out: written again without it, or dropped", async () => {
  const { namesHouse } = await import("./reply-agent.js");
  assert.equal(namesHouse("Austin, any movement on 163rd?", "11435 163rd Avenue Southeast, Renton, WA 98059"), "163rd");
  assert.equal(namesHouse("Dana, did 12 Elm close?", "12 Elm St, Renton, WA"), "Elm", "a two-digit house number is too short to trust; the street still counts");
  assert.equal(namesHouse("Hey Dana, anything ugly cross your desk lately, on or off market?", "12 Elm St, Renton, WA"), "");
  assert.equal(namesHouse("Seen anything on NE 4th?", "1200 NE 8th St, Bellevue, WA"), "", "a direction word alone is not the street");

  const LADDERS_ON = structuredClone(STARTER_SAVED);
  LADDERS_ON.conversationAi.parties.agent.followUp = { ...(LADDERS_ON.conversationAi.parties.agent.followUp || {}), enabled: true,
    ladders: { ...(LADDERS_ON.conversationAi.parties.agent.followUp?.ladders || {}), passed_checkin: { enabled: true, steps: [10, 20] } } };
  const PASSED = { ...LANDED, status: "passed" };
  const { client } = ghlStubFor(["agent"]);
  const ASKS_IF_SOLD = "Hey Dana, did 12 Elm end up closing with that other buyer? Anything else coming up?";

  _resetJobs();
  const store = fakeStore();
  const { job } = await startProactive({ client, locationId: "LOC", saved: LADDERS_ON, store, contactId: "c1", kind: "passed_checkin", offer: PASSED, subject: { step: 10, steps: [10, 20] }, sendsEnabled: true,
    deps: { releaseHeld: true, releaseReason: "test", now: () => NOW, random: () => 0, draft: async () => ({ ...DRAFT, intent: "passed_checkin", reply: ASKS_IF_SOLD }) } });
  await settle();
  assert.equal(job.status, "held", job.error);
  assert.match(job.heldReason, /dropped, not sent: named the house we passed on \(Elm\)/);
  assert.equal(job.draftId, null, "nothing waits on you");

  _resetJobs();
  const fixed = fakeStore();
  const asked = [];
  const { job: j2 } = await startProactive({ client, locationId: "LOC", saved: LADDERS_ON, store: fixed, contactId: "c1", kind: "passed_checkin", offer: PASSED, subject: { step: 10, steps: [10, 20] }, sendsEnabled: true,
    deps: { releaseHeld: true, releaseReason: "test", now: () => NOW, random: () => 0, draft: async (args) => { asked.push(args.outbound.fix || null); return { ...DRAFT, intent: "passed_checkin",
      reply: asked.length === 1 ? ASKS_IF_SOLD : "Hey Dana, anything ugly cross your desk lately, on the market or off? Honestly the worse it looks, the more I like it." }; } } });
  await settle();
  assert.equal(asked.length, 2);
  assert.match(String(asked[1]), /named the house we passed on/, "the second draft was told what tripped the first");
  assert.ok(j2.draftId, j2.heldReason);
  assert.doesNotMatch((await fixed.getReplyDraft(j2.draftId)).reply, /Elm/);
});

// Matt, 2026-10-09: "make sure it's personable yet generic and not
// referencing the past property". A check-in that names any house we've had
// with them is written again, told why, and dropped if it still does.
test("an agent check-in that brings up a past house is written again without it, or dropped", async () => {
  const { client } = ghlStubFor(["agent"]);
  const subject = { ...AGENT_CHECKIN_SUBJECT, reason: "general", pastHouses: ["12 Elm St, Renton, WA 98055", "11435 163rd Avenue Southeast, Renton, WA 98059"] };
  const NAMES_IT = "Hey Dana, know 163rd didn't work out — anything distressed or off-market come across your desk lately?";
  _resetJobs();
  const store = fakeStore();
  store.listOffers = async () => [LANDED];
  const { job } = await startProactive({ client, locationId: "LOC", saved: MODEL_CHECKIN_SAVED, store, contactId: "c1", kind: "agent_pulse", subject, sendsEnabled: true,
    deps: { releaseHeld: true, releaseReason: "test", now: () => NOW, random: () => 0, draft: async () => ({ ...DRAFT, reply: NAMES_IT }) } });
  await settle();
  assert.equal(job.status, "held", job.error);
  assert.match(job.heldReason, /dropped, not sent: named a house from before \(163rd\)/);

  _resetJobs();
  const fixed = fakeStore();
  fixed.listOffers = async () => [LANDED];
  const asked = [];
  const { job: j2 } = await startProactive({ client, locationId: "LOC", saved: MODEL_CHECKIN_SAVED, store: fixed, contactId: "c1", kind: "agent_pulse", subject, sendsEnabled: true,
    deps: { releaseHeld: true, releaseReason: "test", now: () => NOW, random: () => 0, draft: async (args) => { asked.push(args.outbound.fix || null); return { ...DRAFT,
      reply: asked.length === 1 ? NAMES_IT : "Hey Dana, anything distressed or off-market come across your desk lately? The uglier the better." }; } } });
  await settle();
  assert.equal(asked.length, 2);
  assert.match(String(asked[1]), /the check-in is generic/);
  assert.ok(j2.draftId, j2.heldReason);
});

test("a passed house back on the market may be named: that's the news", async () => {
  const LADDERS_ON = structuredClone(STARTER_SAVED);
  LADDERS_ON.conversationAi.parties.agent.followUp = { ...(LADDERS_ON.conversationAi.parties.agent.followUp || {}), enabled: true,
    ladders: { ...(LADDERS_ON.conversationAi.parties.agent.followUp?.ladders || {}), passed_checkin: { enabled: true, steps: [10, 20] } } };
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const { job } = await startProactive({ client, locationId: "LOC", saved: LADDERS_ON, store, contactId: "c1", kind: "passed_checkin", offer: { ...LANDED, status: "passed" }, subject: { step: 10, steps: [10, 20], relisted: true }, sendsEnabled: true,
    deps: { releaseHeld: true, releaseReason: "test", now: () => NOW, random: () => 0, draft: async () => ({ ...DRAFT, intent: "passed_checkin", reply: "Hey Dana, saw 12 Elm is back on the market. Would the seller look at our offer now?" }) } });
  await settle();
  assert.ok(job.draftId, job.heldReason);
});

test("an agent check-in sends itself only with the pulse's own switch", async () => {
  _resetJobs();
  const clean = { ...DRAFT, reply: "Hey Dana, anything coming up that needs work, or anything off market?" };
  const { client } = ghlStubFor(["agent"]);
  const off = fakeStore();
  const { job: j1 } = await startProactive({ client, locationId: "LOC", saved: STARTER_SAVED, store: off, contactId: "c1", kind: "agent_pulse", subject: AGENT_CHECKIN_SUBJECT, sendsEnabled: true,
    deps: { draft: async () => clean } });
  await settle();
  assert.equal((await off.getReplyDraft(j1.draftId)).status, "draft", "without it: the outbox");
  _resetJobs();
  const on = fakeStore();
  const { job: j2 } = await startProactive({ client, locationId: "LOC", saved: STARTER_SAVED, store: on, contactId: "c1", kind: "agent_pulse", subject: AGENT_CHECKIN_SUBJECT, sendsEnabled: true,
    deps: { releaseHeld: true, releaseReason: "the agent check-in may send itself", draft: async () => clean, now: () => NOW, random: () => 0 } });
  await settle();
  assert.equal((await on.getReplyDraft(j2.draftId)).status, "scheduled", "with it: it goes on its own");
});

// Until 2026-09-29 the "I'll send you deals" check-in could be armed once per
// contact, ever: an agent who offered again months later never heard from us.
test("an agent who offers deals again after the check-ins ended gets them again; one still running is left to run", async () => {
  const run = async (prior) => {
    _resetJobs();
    const { client } = ghlStubFor(["agent"]);
    const store = fakeStore();
    store.events.set("LOC|c1", [...prior]);
    const { job } = await startReply({
      client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1",
      message: "Nothing right now but I'll keep you in mind for fixers.",
      deps: { draft: async () => ({ ...DRAFT, intent: "investor_open", confidence: "high", reply: "Appreciate it." }) },
    });
    for (let i = 0; i < 40 && job.status === "running"; i++) await settle();
    assert.equal(job.status, "done", job.error);
    return (await store.listContactEvents("LOC", "c1", { types: ["checkin_requested"] })).filter((e) => e.data?.kind === "source" && !prior.includes(e));
  };
  const ended = [
    { type: "checkin_requested", at: iso(120 * 86400000), dedupeKey: "checkin_requested:source:c1", data: { kind: "source", dueAt: iso(113 * 86400000), left: 0 } },
    { type: "checkin_sent", at: iso(113 * 86400000), data: { requestAt: iso(120 * 86400000), kind: "source" } },
  ];
  assert.equal((await run(ended)).length, 1, "a new chain starts");
  const running = [{ type: "checkin_requested", at: iso(2 * 86400000), data: { kind: "source", dueAt: iso(-5 * 86400000), left: 3 } }];
  assert.equal((await run(running)).length, 0, "the chain already running keeps its own clock");
});

// 2026-12-05 audit: our check-ins ask about off-market houses, so agents echo
// the words when they say no ("nothing now, off-market ones hardly come my
// way"). The bare phrase tagged them deal-source and
// booked six weekly texts. Only an offer to send us houses starts the chain.
const dealSourceAfter = async (message, intent = "investor_open") => {
  _resetJobs();
  const { client, tags } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message,
    deps: { draft: async () => ({ ...DRAFT, intent, confidence: "high", reply: "Appreciate it." }) },
  });
  for (let i = 0; i < 40 && job.status === "running"; i++) await settle();
  assert.equal(job.status, "done", job.error);
  const booked = (await store.listContactEvents("LOC", "c1", { types: ["checkin_requested"] })).filter((e) => e.data?.kind === "source");
  return { booked: booked.length, tagged: tags.some(([m, t]) => m === "POST" && t.includes("deal-source")) };
};

test("an agent who says they rarely get off-market deals is not put on the weekly deal-source texts", async () => {
  for (const no of [
    "Nothing yet. Off market flips hardly ever come my way, will holler if one does.",
    "not today; I seldom see off-market fixers; will let you know",
    "Not at the moment, no first look stuff coming up either",
    "I don't send off market deals to investors, sorry",
    "Don't think I'll send you any off market ones, they go to my team",
  ]) {
    assert.deepEqual(await dealSourceAfter(no), { booked: 0, tagged: false }, no);
  }
  assert.deepEqual(await dealSourceAfter("Seller went another way. I'll send you my off-market listings though", "rejection"), { booked: 0, tagged: false },
    "never under a rejection");
});

test("an agent who says 'I'll send you my off-market listings' still starts the weekly deal-source texts", async () => {
  assert.deepEqual(await dealSourceAfter("Nothing now but I'll send you my off-market listings"), { booked: 1, tagged: true });
  assert.deepEqual(await dealSourceAfter("Happy to add you to my list for first look deals"), { booked: 1, tagged: true });
  // Review, 2026-12-05: "add" inside "address" or "adding" is not a no, and
  // a list can have a two-word name.
  for (const yes of [
    "Not sure the address, I'll send you my off-market listings",
    "Not adding anything new, but I'll send off market ones your way",
    "I'll add you to my off market list",
    "Happy to add you to our first look list",
    "I'll put you on my off market list",
  ]) {
    assert.deepEqual(await dealSourceAfter(yes), { booked: 1, tagged: true }, yes);
  }
});

// Off-market (shared/off-market.js): an ask that actually went is written
// down, whoever wrote it, so the next one waits a month.
test("a sent text that asks an agent for off-market houses is recorded; a plain reply isn't", async () => {
  const ask = { ...openDraft(), party: "agent", intent: "small_talk", reply: "Sounds good. If anything comes your way off market, I'd love a first look." };
  const store = fakeStore([ask, { ...openDraft(), id: "d2", contactId: "c2", party: "agent", reply: "Thanks, talk soon." }]);
  const client = { call: async () => ({ messageId: "m1" }) };
  await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true });
  const ev = await store.listContactEvents("LOC", "c1", { types: ["offmarket_asked"] });
  assert.equal(ev.length, 1);
  await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d2", live: true });
  assert.equal((await store.listContactEvents("LOC", "c2", { types: ["offmarket_asked"] })).length, 0);
});

/* ---------- you stopped the bot on them (shared/bot-hold.js, 2026-10-01) ---------- */
// Matt: Stop on a thread means nothing goes to that person by itself — no
// nudge, no check-in, no letter, no auto-reply — and their texts still get a
// draft that waits for him. Before this, the stop was read by a few drivers
// and the reply agent, the scheduler and the senders ignored it.

const stopOn = (store, contactId = "c1", data = {}, at = new Date(NOW - 3600000).toISOString()) => {
  const key = `LOC|${contactId}`;
  store.events.set(key, [...(store.events.get(key) || []), { type: "drive_stopped", contactId, at, source: "operator", data: { reason: "", ...data } }]);
  return store;
};

test("decideAutoSend names you stopping the bot before anything else, and nothing can release it", async () => {
  const { HELD_FOR_A_PERSON, releaseForAudit } = await import("./reply-agent.js");
  const cfg = conversationConfig(AUTO_SAVED);
  const ok = { ok: true, flags: [] };
  const stopped = { held: true, kind: "stopped", until: null };
  const d = decideAutoSend({ gate: ok, party: "agent", intent: "question", config: cfg, sendsEnabled: true, hold: stopped });
  assert.equal(d.send, false);
  assert.equal(d.code, "bot_stopped");
  assert.equal(d.reason, "you stopped the bot on them — it waits for you");
  assert.equal(decideAutoSend({ gate: { ok: false, flags: ["x"] }, party: "agent", intent: "counter", config: cfg, sendsEnabled: true, hold: stopped }).code, "bot_stopped", "first, before the gates");
  const paused = decideAutoSend({ gate: ok, party: "agent", intent: "question", config: cfg, sendsEnabled: true, hold: { held: true, kind: "paused", until: "2026-10-15T18:00:00Z" } });
  assert.equal(paused.reason, "paused until Oct 15 — it waits for you");
  // A stop is not a person's call on these words: no check-in clock, and
  // neither the nightly audit nor the counter band can release it.
  assert.equal(HELD_FOR_A_PERSON.has("bot_stopped"), false);
  assert.equal(releaseForAudit({ auto: d, gate: ok, draft: { intent: "question", reply: "ok" }, deps: { releaseHeld: true } }).send, false);
  assert.equal(releaseUnderGuard({ base: d, party: "agent", intent: "counter", config: cfg, guard: { kind: "band", passed: true } }).send, false);
  assert.equal(decideAutoSend({ gate: ok, party: "agent", intent: "question", config: cfg, sendsEnabled: true, hold: { held: false } }).send, true, "not held: as before");
});

test("a reply to someone you stopped is drafted and waits — it never schedules itself, even on the auto-send list", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = stopOn(fakeStore());
  store.listOffers = async () => OFFERS;
  let drafted = 0;
  const { job } = await startReply({
    client, locationId: "LOC", saved: AUTO_SAVED, store, contactId: "c1", message: "still interested?", sendsEnabled: true,
    deps: { draft: async () => { drafted++; return DRAFT; }, now: () => NOW, random: () => 0 },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(drafted, 1, "their text still gets a draft");
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.status, "draft");
  assert.equal(d.autoSend.decided, false);
  assert.equal(d.autoSend.reason, "you stopped the bot on them — it waits for you");
  assert.equal(job.scheduledFor, null);
});

test("a stopped person's held reply starts no check-in clock — the machine would only be texting them later", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = stopOn(fakeStore());
  store.listOffers = async () => [{ id: "o1", ...OFFERS[0], contactId: "c1" }];
  const { job } = await startReply({
    client, locationId: "LOC", saved: AUTO_SAVED, store, contactId: "c1", message: "would you do 425k?", sendsEnabled: true,
    deps: { draft: async () => ({ ...DRAFT, intent: "counter", needsHuman: true, humanReason: "they named a number", counterAmount: 425000,
      reply: "Let me run 425k by my partner and get back to you." }), now: () => NOW, random: () => 0 },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.status, "draft");
  assert.match(d.autoSend.reason, /you stopped the bot on them/);
  const clocks = await store.listContactEvents("LOC", "c1", { types: ["checkin_requested"] });
  assert.equal(clocks.length, 0);
});

test("nothing the machine starts is drafted for someone you stopped, and no model call is made", async () => {
  _resetJobs();
  const store = stopOn(withTheirTake(fakeStore()));
  store.listOffers = async () => [LANDED];
  let drafted = 0;
  const r = await startProactive({
    client: deadClient, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", kind: "realm_check", offer: LANDED, sendsEnabled: true,
    deps: { draft: async () => { drafted++; return DRAFT; }, now: () => NOW },
  });
  assert.equal(r.job, null);
  assert.equal(r.skipped, "you stopped the bot on them");
  assert.equal(drafted, 0);
  const paused = stopOn(withTheirTake(fakeStore()), "c1", { until: new Date(NOW + 5 * 86400000).toISOString() });
  paused.listOffers = async () => [LANDED];
  const p = await startProactive({ client: deadClient, locationId: "LOC", saved: STARTER_SAVED, store: paused, contactId: "c1", kind: "realm_check", offer: LANDED, deps: { now: () => NOW } });
  assert.equal(p.skipped, "paused until Sep 9");
});

test("a float you press yourself still drafts while the bot is stopped, and waits for your Send", async () => {
  _resetJobs();
  const on = { ...STARTER_SAVED, conversationAi: { ...STARTER_SAVED.conversationAi, parties: { ...STARTER_SAVED.conversationAi.parties, agent: { ...STARTER_SAVED.conversationAi.parties.agent, autoSend: { enabled: true, intents: ["realm_check"] } } } } };
  const { client } = ghlStubFor(["agent"]);
  const store = stopOn(withTheirTake(fakeStore()));
  store.listOffers = async () => [LANDED];
  const { job } = await startProactive({
    client, locationId: "LOC", saved: on, store, contactId: "c1", kind: "realm_check", offer: LANDED, sendsEnabled: true, personAsked: true,
    deps: { draft: async () => ({ ...DRAFT, intent: "realm_check", reply: "We'd land around 410k as-is. In the realm for the seller?" }), now: () => NOW, random: () => 0 },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.status, "draft");
  assert.match(d.autoSend.reason, /you stopped the bot on them/);
});

test("a reply counting down when you pressed Stop goes back to waiting at send time, not left 'sending'", async () => {
  const { client } = ghlStub();
  const store = stopOn(fakeStore([{ ...openDraft(), status: "sending", sendingAt: iso(1000), party: "agent", intent: "question", inbound: "still interested?", flags: [], autoSend: { decided: true, reason: "" } }]));
  const r = await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true, auto: true, now: NOW });
  assert.equal(r.skipped, "you stopped the bot on them");
  const d = await store.getReplyDraft("d1");
  assert.equal(d.status, "draft");
  assert.equal(d.sendAt, null);
  assert.equal(d.sendingAt, null);
  assert.match(d.flags.join(" "), /held: you stopped the bot on them/);
  assert.equal(d.autoSend.decided, false);
});

test("a nudge counting down when you pressed Stop is binned at send time", async () => {
  const { client } = ghlStub();
  const store = stopOn(fakeStore([{ id: "d1", locationId: "LOC", contactId: "c1", status: "sending", channel: "sms", party: "agent", createdAt: iso(1000), flags: [],
    reply: "Any word from the seller on 12 Elm?", inbound: "", outbound: { kind: "offer_nudge", offerId: "o1" } }]));
  const r = await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true, auto: true, now: NOW });
  assert.equal(r.skipped, "you stopped the bot on them");
  const d = await store.getReplyDraft("d1");
  assert.equal(d.status, "dismissed");
  assert.match(d.flags.join(" "), /you stopped the bot on them — not sent/);
});

test("a person pressing Send still sends while the bot is stopped — a person is deciding", async () => {
  const store = stopOn(fakeStore([{ ...openDraft(), party: "agent", intent: "question", flags: [] }]));
  const client = { call: async () => ({ messageId: "m1" }) };
  const r = await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true, now: NOW });
  assert.equal(r.draft.status, "sent");
});

test("while stopped, the offer letter waits on the draft as a suggestion and the reply keeps the model's own words", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = stopOn(fakeStore());
  store.listOffers = async () => [{ id: "o1", ...OFFERS[0], contactId: "c1" }];
  let sends = 0;
  const { job } = await startReply({
    client, locationId: "LOC", saved: AUTO_SAVED, store, contactId: "c1", message: "Thanks, I'll run it by my sellers and get back to you.", sendsEnabled: true,
    deps: { draft: async () => ({ ...DRAFT, intent: "question", reply: "Sounds good, talk soon." }),
      sendOfferDocs: async () => { sends++; return { ok: true, channels: ["sms"] }; }, now: () => NOW, random: () => 0 },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  const send = d.actions.find((x) => x.type === "send_offer");
  assert.ok(send, "the letter is still offered");
  assert.equal(send.mode, "ask");
  assert.match(send.why, /held:/);
  assert.equal(sends, 0, "nothing sent the letter");
  assert.equal(d.reply, "Sounds good, talk soon.", "not 'sent our letter of intent over'");
  assert.equal(d.status, "draft");
});

test("while stopped, a drip workflow, a booking or a dataroom invite becomes a suggestion; tags still run", async () => {
  const { holdActionsWhileStopped, HELD_WHILE_STOPPED } = await import("./reply-agent.js");
  for (const t of ["send_offer", "send_dataroom_invite", "add_to_workflow", "requote_from_agent_numbers", "book_call", "revise_offer_to_counter", "agree_investor_price"]) {
    assert.ok(HELD_WHILE_STOPPED.has(t), t);
  }
  const plan = { auto: [
    { id: "a1", type: "add_tags", mode: "auto", tags: ["tier-1"] },
    { id: "a2", type: "add_to_workflow", mode: "auto", workflowName: "TIER 1", why: "deal available" },
    { id: "a3", type: "book_call", mode: "auto" },
  ], suggested: [] };
  const r = holdActionsWhileStopped(plan, "you stopped the bot on them");
  assert.deepEqual(r.plan.auto.map((x) => x.id), ["a1"]);
  assert.deepEqual(r.plan.suggested.map((x) => [x.id, x.mode]), [["a2", "ask"], ["a3", "ask"]]);
  assert.equal(r.plan.suggested[0].why, "deal available — held: you stopped the bot on them");
  assert.deepEqual(r.held.map((x) => x.id), ["a2", "a3"]);
});

test("Stop pulls back the machine's texts waiting to go and holds a reply that was about to send", async () => {
  const { standDownForHold } = await import("./reply-agent.js");
  const { client } = ghlStub();
  const store = fakeStore([
    { id: "d1", locationId: "LOC", contactId: "c1", status: "scheduled", party: "agent", createdAt: iso(3000), flags: [], reply: "x", inbound: "", outbound: { kind: "offer_nudge", offerId: "o1" }, sendAt: iso(-60000) },
    { id: "d2", locationId: "LOC", contactId: "c1", status: "draft", party: "agent", createdAt: iso(2000), flags: [], reply: "x", inbound: "", outbound: { kind: "price_drop", offerId: "o2" } },
    { id: "d3", locationId: "LOC", contactId: "c1", status: "scheduled", party: "agent", createdAt: iso(1000), flags: [], reply: "Sounds good.", inbound: "ok thanks", outbound: null, sendAt: iso(-60000), autoSend: { decided: true, reason: "" } },
    { id: "d4", locationId: "LOC", contactId: "c1", status: "draft", party: "agent", createdAt: iso(900), flags: [], reply: "Yes.", inbound: "still on?", outbound: null },
    { id: "d5", locationId: "LOC", contactId: "c1", status: "sending", party: "agent", createdAt: iso(800), flags: [], reply: "x", inbound: "", outbound: { kind: "offer_nudge" } },
    { id: "d9", locationId: "LOC", contactId: "c2", status: "scheduled", party: "agent", createdAt: iso(800), flags: [], reply: "x", inbound: "", outbound: { kind: "offer_nudge" } },
  ]);
  const r = await standDownForHold({ client, store, locationId: "LOC", contactId: "c1", why: "you stopped the bot on them", now: NOW });
  assert.deepEqual(r.pulled.sort(), ["d1", "d2"]);
  assert.deepEqual(r.held, ["d3"]);
  assert.equal((await store.getReplyDraft("d1")).status, "dismissed");
  assert.match((await store.getReplyDraft("d1")).flags.join(" "), /you stopped the bot on them — not sent/);
  const d3 = await store.getReplyDraft("d3");
  assert.equal(d3.status, "draft");
  assert.equal(d3.sendAt, null);
  assert.match(d3.flags.join(" "), /held: you stopped the bot on them/);
  assert.equal((await store.getReplyDraft("d4")).status, "draft", "a reply already waiting for you keeps waiting");
  assert.equal((await store.getReplyDraft("d5")).status, "sending", "out of our hands");
  assert.equal((await store.getReplyDraft("d9")).status, "scheduled", "someone else");
});


/* ---------- 2026-10-02: the written offer goes with a no ---------- */

// Matt: "more proactively send out offers, even if it doesn't make sense for
// the agent or if the number they say they have some pushback on it … so that
// they have it in front of them." A no to a number we floated now carries the
// written offer, for their records — before anything files the offer dead.
const FLOATED_OFFER = { ...NEGOTIATION_OFFER, status: "new" };
const floatSent = { id: "d-float", contactId: "c1", status: "sent", sentAt: new Date(Date.now() - 2 * 86400000).toISOString(),
  outbound: { kind: "realm_check", offerId: "o1", address: "12 Elm St" }, inbound: "", reply: "Based on our analysis we can likely do around 300ish on 12 Elm" };
const pushSaved = (afterFloat = { enabled: true, onPushback: true }) => ({
  ...STARTER_SAVED,
  conversationAi: { ...STARTER_SAVED.conversationAi, parties: { ...STARTER_SAVED.conversationAi.parties,
    agent: { ...STARTER_SAVED.conversationAi.parties.agent,
      sendOffer: { ...(STARTER_SAVED.conversationAi.parties.agent.sendOffer || {}), afterFloat } } } },
});
const floatedStore = (offer, drafts = [floatSent]) => {
  const store = fakeStore(drafts);
  store.listOffers = async () => [offer];
  store.getOffer = async () => offer;
  return store;
};

test("a first no on a floated number sends the written offer and still asks for their counter", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const offer = { ...FLOATED_OFFER };
  const store = floatedStore(offer);
  const order = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: pushSaved(), store, contactId: "c1", sendsEnabled: true,
    message: "too aggressive, they're not interested",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "rejection", confidence: "high", needsHuman: false, reply: "Any chance they'd counter?", propertyAddress: "12 Elm St" }),
      sendOfferDocs: async (args) => { order.push(["send", args]); return { ok: true, address: "12 Elm St", channels: ["sms", "email"] }; },
      noteFirstDecline: async () => { order.push(["first no"]); offer.declinedOnce = { at: new Date().toISOString() }; return { ok: true, address: offer.address }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  const send = order.find(([k]) => k === "send")?.[1];
  assert.ok(send, `the written offer went: ${d.actions.map((a) => `${a.type}:${a.status}`)}`);
  assert.equal(send.forRecord, true);
  assert.equal(send.offerId, "o1");
  assert.deepEqual(send.channels, ["sms", "email"]);
  assert.equal(d.reply, "Any chance they'd counter? I'll send our written offer over anyway so you have it on file.");
  assert.ok(d.actions.some((a) => a.type === "note_first_decline" && a.status === "done"), "still asks for their number");
});

test("their pass gets the written offer before the offer is filed passed", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const offer = { ...FLOATED_OFFER };
  const store = floatedStore(offer);
  const order = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: pushSaved(), store, contactId: "c1", sendsEnabled: true,
    message: "seller needs 600k firm",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "counter", confidence: "high", needsHuman: false, counterAmount: 600000, reply: "Let me check.", propertyAddress: "12 Elm St" }),
      sendOfferDocs: async (args) => { order.push("send"); return { ok: true, address: "12 Elm St", channels: ["sms", "email"] }; },
      setOfferStatus: async ({ status }) => { order.push(status); return { ok: true, address: offer.address, status }; },
    },
  });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.intent, "rejection", d.summary);
  assert.ok(order.includes("send"), `paper went: ${order}`);
  if (order.includes("passed")) assert.ok(order.indexOf("send") < order.indexOf("passed"), `the paper before the pass: ${order}`);
  // 2026-11-09: the line goes before the closing question, so the NEXT ONE ask stays last.
  assert.match(d.reply, /too far apart on this one, so I'll pass\. .*I'll send our written offer over anyway so you have it on file\. Got anything else that needs work or would be a good flip\?$/);
});

test("a counter inside the pass line is left for Matt — no paper", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = floatedStore({ ...FLOATED_OFFER });
  let sent = 0;
  const { job } = await startReply({
    client, locationId: "LOC", saved: pushSaved(), store, contactId: "c1", sendsEnabled: true,
    message: "could they do 310?",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "counter", confidence: "high", needsHuman: false, counterAmount: 310000, reply: "Let me check.", propertyAddress: "12 Elm St" }),
      sendOfferDocs: async () => { sent++; return { ok: true, address: "12 Elm St", channels: ["sms"] }; },
    },
  });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.intent, "counter");
  assert.equal(sent, 0);
  assert.ok(!(d.actions || []).some((a) => a.via === "for record"));
});

test("we_passed, a house that sold and an opt-out get no paper", async () => {
  for (const [label, offer, message, draft] of [
    ["we passed", { ...FLOATED_OFFER, status: "we_passed" }, "no thanks", { intent: "rejection", reply: "Understood." }],
    ["sold", { ...FLOATED_OFFER }, "that one already sold", { intent: "rejection", reply: "Got it, thanks for letting me know." }],
    ["opt out", { ...FLOATED_OFFER }, "stop texting me", { intent: "opt_out", reply: "" }],
  ]) {
    _resetJobs();
    const { client } = ghlStubFor(["agent"]);
    const store = floatedStore(offer);
    let sent = 0;
    const { job } = await startReply({
      client, locationId: "LOC", saved: pushSaved(), store, contactId: "c1", sendsEnabled: true, message,
      deps: {
        draft: async () => ({ ...DRAFT, confidence: "high", needsHuman: false, propertyAddress: "12 Elm St", ...draft }),
        sendOfferDocs: async () => { sent++; return { ok: true, address: "12 Elm St", channels: ["sms"] }; },
        setOfferStatus: async ({ status }) => ({ ok: true, address: offer.address, status }),
        noteFirstDecline: async () => ({ ok: true, address: offer.address }),
      },
    });
    await settle();
    assert.equal(sent, 0, label);
    const d = job.draftId ? await store.getReplyDraft(job.draftId) : null;
    assert.ok(!(d?.actions || []).some((a) => a.via === "for record"), label);
  }
});

test("a failed for-record send puts the model's words back without holding the reply", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const offer = { ...FLOATED_OFFER };
  const store = floatedStore(offer);
  const { job } = await startReply({
    client, locationId: "LOC", saved: pushSaved(), store, contactId: "c1", sendsEnabled: true,
    message: "they're not interested at that number",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "rejection", confidence: "high", needsHuman: false, reply: "Any chance they'd counter?", propertyAddress: "12 Elm St" }),
      sendOfferDocs: async () => ({ ok: false, reason: "contact has no phone" }),
      noteFirstDecline: async () => { offer.declinedOnce = { at: new Date().toISOString() }; return { ok: true, address: offer.address }; },
    },
  });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.reply, "Any chance they'd counter?");
  assert.ok(!/the offer didn't go out/.test(String(d.autoSend?.reason || "")), `not held for the paper: ${d.autoSend?.reason}`);
  assert.ok((d.flags || []).some((f) => /written offer didn't go/.test(f)));
});

test("a held reply offers the paper as one click instead of sending it", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = floatedStore({ ...FLOATED_OFFER });
  let sent = 0;
  const { job } = await startReply({
    client, locationId: "LOC", saved: pushSaved(), store, contactId: "c1", sendsEnabled: true,
    message: "not interested, the seller is upset",
    deps: {
      // Low confidence: the reply waits for a person.
      draft: async () => ({ ...DRAFT, intent: "rejection", confidence: "low", needsHuman: false, reply: "Any chance they'd counter?", propertyAddress: "12 Elm St" }),
      sendOfferDocs: async () => { sent++; return { ok: true, address: "12 Elm St", channels: ["sms"] }; },
      noteFirstDecline: async () => ({ ok: true, address: "12 Elm St" }),
    },
  });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(sent, 0);
  assert.equal(d.reply, "Any chance they'd counter?");
  const ask = (d.actions || []).find((a) => a.via === "for record");
  assert.equal(ask?.mode, "ask");
  assert.equal(ask?.forRecord, true);
});

test("with the switch off, or no number ever floated, a no carries no paper", async () => {
  for (const [label, saved, drafts] of [
    ["switch off", pushSaved({ enabled: true, onPushback: false }), [floatSent]],
    ["never floated", pushSaved(), []],
  ]) {
    _resetJobs();
    const { client } = ghlStubFor(["agent"]);
    const offer = { ...FLOATED_OFFER };
    const store = floatedStore(offer, drafts);
    let sent = 0;
    const { job } = await startReply({
      client, locationId: "LOC", saved, store, contactId: "c1", sendsEnabled: true, message: "not interested",
      deps: {
        draft: async () => ({ ...DRAFT, intent: "rejection", confidence: "high", needsHuman: false, reply: "Any chance they'd counter?", propertyAddress: "12 Elm St" }),
        sendOfferDocs: async () => { sent++; return { ok: true, address: "12 Elm St", channels: ["sms"] }; },
        noteFirstDecline: async () => ({ ok: true, address: offer.address }),
      },
    });
    await settle();
    assert.equal(sent, 0, label);
    const d = await store.getReplyDraft(job.draftId);
    assert.equal(d.reply, "Any chance they'd counter?", label);
  }
});


/* ---------- 2026-10-02: links in deal texts get them blocked ---------- */

// Fourteen days of our texts: a deal text carrying the package link was
// blocked by the carriers (Error 30007) 32% of the time to a buyer who'd
// never written back, 9% to one who had; the same texts without a link, 0 of
// 121. With dispoAutopilot.blastLink "on_reply" the text asks if they want
// the details and the link goes when they answer.
const linkLaterBlast = () => {
  const queued = "Hey Alex, new one in Tacoma: 7034 South K Street, moderate rehab. Buyer price 329k, ARV around 499k, rehab about 45k. Interested?";
  const open = { ...openDraft(), status: "scheduled", party: "investor", intent: "blast_open", contactName: "Alex Buyer", inbound: "", reply: queued,
    outbound: { kind: "blast_open", offerId: "o1", address: "7034 South K Street, Tacoma, Washington 98408", label: "dispo-7034-south-k-street" },
    propertyAddress: "7034 South K Street, Tacoma, Washington 98408" };
  const store = fakeStore([open]);
  store.getOffer = async () => ({ id: "o1", locationId: "LOC", address: "7034 South K Street, Tacoma, Washington 98408",
    calc: { inputs: { arv: 499000, repairs: 45000 } }, deal: { stage: "under_contract", contractPrice: 318000, assignmentFee: 11000 } });
  store.getOfferSettings = async () => ({ wholesaleFee: 30000, dispoAutopilot: { blastLink: "on_reply" } });
  store.listDatarooms = async () => [{ id: "r1", locationId: "LOC", offerId: "o1", status: "active", kind: "deal", snapshot: {} }];
  const invites = [];
  store.createDataroomInvite = async (doc) => { const row = { ...doc, id: `i${invites.length + 1}`, status: "active" }; invites.push(row); return row; };
  store.logDataroomEvent = async () => {};
  return { store, invites };
};

test("a deal text goes without its link when links wait for a reply — cold deal texts with a link were blocked by the carriers", async () => {
  const { store, invites } = linkLaterBlast();
  const calls = [];
  const client = { call: async (path, opts) => { calls.push([path, opts]); return { messageId: "m1" }; } };
  await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true, auto: true, readThread: async () => "", dataroomBaseUrl: "https://deals.example" });
  const sms = calls.find(([p]) => p === "/conversations/messages")[1].body.message;
  assert.doesNotMatch(sms, /https?:/, sms);
  assert.match(sms, /Buyer price 329k/);
  assert.match(sms, /walk it\? Happy to send photos and numbers\.$/, "says the details are there for the asking");
  assert.equal(invites.length, 0, "no link is minted for a text that doesn't carry one");
  assert.equal((await store.getReplyDraft("d1")).blastWithoutLink, true);
  assert.equal(normalizeDispoAutopilot({}).blastLink, "always");
  assert.equal(normalizeDispoAutopilot({ blastLink: "on_reply" }).blastLink, "on_reply");
});

// 2026-10-15: the last look before a buyer text leaves by itself. With links
// on every deal text, a buyer who never wrote back would get one — what the
// carriers blocked a third of the time.
test("a deal text that still says what the carriers block waits for you instead of going by itself", async () => {
  const { store, invites } = linkLaterBlast();
  store.getOfferSettings = async () => ({ wholesaleFee: 30000, dispoAutopilot: { blastLink: "always" } });
  store.updateDataroomInvite = async (id, patch) => { const row = invites.find((i) => i.id === id); if (row) Object.assign(row, patch); return true; };
  store.getDataroomInvite = async (id) => invites.find((i) => i.id === id) || null;
  const calls = [];
  const client = { call: async (path, opts) => { calls.push([path, opts]); return { messageId: "m1" }; } };
  const r = await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true, auto: true, readThread: async () => "", dataroomBaseUrl: "https://deals.example" });
  assert.equal(r.held, true);
  assert.equal(calls.filter(([p]) => p === "/conversations/messages").length, 0, "nothing went");
  const d = await store.getReplyDraft("d1");
  assert.equal(d.status, "draft");
  assert.ok(d.flags.some((f) => /carriers block texts like this — it says "a link"/.test(f)), d.flags.join(" · "));
  assert.ok(invites.every((i) => i.status === "revoked"), "the link minted for it is taken back");
  // You pressing Send is you deciding: it goes.
  await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true, readThread: async () => "", dataroomBaseUrl: "https://deals.example" });
  assert.match(calls.find(([p]) => p === "/conversations/messages")[1].body.message, /https:\/\/deals\.example\/d\//);
});

test("a buyer who has written back still gets the link with a deal text", async () => {
  const { store, invites } = linkLaterBlast();
  store.getOfferSettings = async () => ({ wholesaleFee: 30000, dispoAutopilot: { blastLink: "always" } });
  store.getDataroomInvite = async (id) => invites.find((i) => i.id === id) || null;
  store.getInvestor = async () => ({ contactId: "c1", doc: { lastRepliedAt: "2026-10-01T00:00:00Z" } });
  const calls = [];
  const client = { call: async (path, opts) => { calls.push([path, opts]); return { messageId: "m1" }; } };
  await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true, auto: true, readThread: async () => "", dataroomBaseUrl: "https://deals.example" });
  assert.match(calls.find(([p]) => p === "/conversations/messages")[1].body.message, /https:\/\/deals\.example\/d\//);
  assert.equal((await store.getReplyDraft("d1")).status, "sent");
});

test("a walkthrough text that says cash waits for you", async () => {
  const draft = { ...openDraft(), status: "scheduled", party: "investor", intent: "showing_reminder", inbound: "",
    reply: "See you tomorrow at 41 Alder Way, Thu 4–5pm. Bring proof of cash.", outbound: { kind: "showing_reminder", offerId: "o1", address: "41 Alder Way, Kent, WA" } };
  const store = fakeStore([draft]);
  store.getInvestor = async () => ({ contactId: "c1", doc: { lastRepliedAt: "2026-10-01T00:00:00Z" } });
  const calls = [];
  const client = { call: async (path, opts) => { calls.push([path, opts]); return { messageId: "m1" }; } };
  const r = await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true, auto: true, readThread: async () => "" });
  assert.equal(r.held, true);
  assert.equal(calls.filter(([p]) => p === "/conversations/messages").length, 0);
  assert.ok((await store.getReplyDraft("d1")).flags.some((f) => /"cash"/.test(f)));
});

const sentWithoutLink = () => ({ ...openDraft(), id: "d-blast", status: "sent", sentAt: new Date(Date.now() - 3600000).toISOString(), party: "investor", intent: "blast_open",
  inbound: "", blastWithoutLink: true, outbound: { kind: "blast_open", offerId: "o1", address: "7034 South K Street, Tacoma, Washington 98408" },
  propertyAddress: "7034 South K Street, Tacoma, Washington 98408" });

test("a buyer who answers a deal text that went without its link gets the link", async () => {
  _resetJobs();
  const { client } = ghlStub();
  client.call = ((orig) => async (path, opts) => {
    if (/^\/contacts\/c1$/.test(path)) return { contact: { id: "c1", firstName: "Alex", lastName: "Buyer", tags: ["investor"] } };
    return orig(path, opts);
  })(client.call);
  const store = fakeStore([sentWithoutLink()]);
  const saved = { ...SAVED, conversationAi: { enabled: true, parties: { investor: { autoSend: { enabled: true, intents: ["interested"] } } } } };
  const invites = [];
  const deps = {
    draft: async () => ({ ...DRAFT, intent: "interested", confidence: "high", reply: "Here you go.", propertyAddress: "", counterAmount: 0 }),
    dataroomInviteGuard: async () => ({ ok: false, reason: "" }),
    issueDataroomInvite: async (a) => { invites.push(a); return { sent: true, address: "7034 South K Street" }; },
  };
  const { job } = await startReply({ client, locationId: "LOC", saved, store, contactId: "c1", message: "yeah send it over", channel: "sms", sendsEnabled: true, deps });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  const act = d.actions.find((a) => a.type === "send_dataroom_invite");
  assert.ok(act, `the link was planned: ${d.actions.map((a) => a.type)}`);
  assert.equal(act.mode, "auto");
  assert.equal(act.status, "done");
  assert.equal(invites[0]?.addressHint, "7034 South K Street, Tacoma, Washington 98408", "the deal the text was about, though they didn't name it");
});

test("a buyer who passes on it gets no link", async () => {
  _resetJobs();
  const { client } = ghlStub();
  client.call = ((orig) => async (path, opts) => {
    if (/^\/contacts\/c1$/.test(path)) return { contact: { id: "c1", firstName: "Alex", lastName: "Buyer", tags: ["investor"] } };
    return orig(path, opts);
  })(client.call);
  const store = fakeStore([sentWithoutLink()]);
  const invites = [];
  const { job } = await startReply({ client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "not for me, too far north", channel: "sms", sendsEnabled: true,
    deps: {
      draft: async () => ({ ...DRAFT, intent: "passing", confidence: "high", reply: "Understood, thanks.", propertyAddress: "", counterAmount: 0 }),
      issueDataroomInvite: async (a) => { invites.push(a); return { sent: true }; },
    } });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(invites.length, 0);
  assert.ok(!(d.actions || []).some((a) => a.type === "send_dataroom_invite"));
});

// 3831 Bagley (2026-10-17): a county-records buyer answered the deal text with
// "What? Why are you sending this to us?". It read as a question, a question
// was enough for the link, and the package went out on its own with nothing
// answering him. He texted Stop three hours later.
const answerTheLinkLessText = async ({ message, intent, autoIntents = [intent] }) => {
  _resetJobs();
  const { client } = ghlStub();
  client.call = ((orig) => async (path, opts) => {
    if (/^\/contacts\/c1$/.test(path)) return { contact: { id: "c1", firstName: "Alex", lastName: "Buyer", tags: ["investor"] } };
    return orig(path, opts);
  })(client.call);
  const store = fakeStore([sentWithoutLink()]);
  const saved = { ...SAVED, conversationAi: { enabled: true, parties: { investor: { autoSend: { enabled: true, intents: autoIntents } } } } };
  const invites = [];
  const deps = {
    draft: async () => ({ ...DRAFT, intent, confidence: "high", reply: "It's Matt, I fix up and sell houses around Seattle.", propertyAddress: "", counterAmount: 0 }),
    dataroomInviteGuard: async () => ({ ok: false, reason: "" }),
    issueDataroomInvite: async (a) => { invites.push(a); return { sent: true, address: "7034 South K Street" }; },
  };
  const { job } = await startReply({ client, locationId: "LOC", saved, store, contactId: "c1", message, channel: "sms", sendsEnabled: true, deps });
  await settle();
  assert.equal(job.status, "done", job.error);
  return { d: await store.getReplyDraft(job.draftId), invites };
};

test("a buyer who asks why we're texting them doesn't get the package link", async () => {
  for (const message of ["What? Why are you sending this to us?", "who is this", "How did you get my number?", "Wrong number", "Do I know you?"]) {
    const { d, invites } = await answerTheLinkLessText({ message, intent: "question" });
    assert.equal(invites.length, 0, `no link for "${message}"`);
    assert.ok(!(d.actions || []).some((a) => a.type === "send_dataroom_invite"), `${message}: ${(d.actions || []).map((a) => a.type)}`);
  }
});

test("a buyer who asks about the house itself still gets the package link", async () => {
  const { d, invites } = await answerTheLinkLessText({ message: "What's the ARV based on? Who did the rehab number?", intent: "question" });
  assert.equal(invites.length, 1);
  assert.equal(d.actions.find((a) => a.type === "send_dataroom_invite")?.status, "done");
});

test("the package link waits with a reply that waits for you", async () => {
  const { d, invites } = await answerTheLinkLessText({ message: "Is it vacant?", intent: "question", autoIntents: [] });
  assert.equal(invites.length, 0, "nothing went by itself while the answer sits with you");
  const link = d.actions.find((a) => a.type === "send_dataroom_invite");
  assert.ok(link, "the link is there for you to send");
  assert.equal(link.mode, "ask");
  assert.equal(link.status, "pending");
  assert.equal(link.addressHint, "7034 South K Street, Tacoma, Washington 98408");
});

// Stop outreach on a deal holds the texts the machine starts (2026-10-27,
// 1146 N 77th). A buyer who answers the deal text and wants it gets the
// package link with the answer, as on any other deal.
test("a buyer who answers the deal text on a deal you stopped outreach on gets the package link with the answer", async () => {
  _resetJobs();
  const { client } = ghlStub();
  client.call = ((orig) => async (path, opts) => {
    if (/^\/contacts\/c1$/.test(path)) return { contact: { id: "c1", firstName: "Alex", lastName: "Buyer", tags: ["investor"] } };
    return orig(path, opts);
  })(client.call);
  const store = fakeStore([sentWithoutLink()]);
  store.getOffer = async (id) => (id === "o1" ? { id: "o1", locationId: "LOC", address: "7034 South K Street, Tacoma, Washington 98408",
    deal: { stage: "under_contract", investors: [], outreachStopped: { at: new Date(Date.now() - 600000).toISOString(), by: "you" } } } : null);
  const saved = { ...SAVED, conversationAi: { enabled: true, parties: { investor: { autoSend: { enabled: true, intents: ["interested"] } } } } };
  const invites = [];
  const deps = {
    draft: async () => ({ ...DRAFT, intent: "interested", confidence: "high", reply: "Here you go.", propertyAddress: "", counterAmount: 0 }),
    dataroomInviteGuard: async () => ({ ok: false, reason: "" }),
    issueDataroomInvite: async (a) => { invites.push(a); return { sent: true, address: "7034 South K Street" }; },
  };
  const { job } = await startReply({ client, locationId: "LOC", saved, store, contactId: "c1", message: "yeah send it over", channel: "sms", sendsEnabled: true, deps });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.ok((d.actions || []).some((a) => a.type === "send_dataroom_invite" && a.mode === "auto"), `the link goes with the answer: ${(d.actions || []).map((a) => a.type)}`);
  assert.ok(!(d.warnings || []).some((w) => /stopped outreach/.test(w)), "no stop warning");
});

// 2026-10-02 review: an agent's "we're mutual!" changed nothing — the offer
// stayed "sent" and the deal waited for someone to promote it by hand.
test("an agent saying it's signed puts Promote on the row, with the closing date they named", async () => {
  _resetJobs();
  const { client } = ghlStub();
  const store = fakeStore();
  // Our offer is hot — they said the number works — so "we're mutual" is ours.
  store.listOffers = async () => [{ id: "o1", contactId: "c1", address: "12 Elm St", status: "sent", cashAmount: 410000, sends: [{ ts: iso(86400000) }], realm: { answer: "yes", ts: iso(3600000) } }];
  const { job } = await startReply({
    client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "Seller signed, we're mutual! Closing 10/24.",
    deps: { draft: async () => ({ ...DRAFT, intent: "status_check", reply: "That's great news, thank you!", summary: "They say it's signed." }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  const promote = (d.actions || []).find((a) => a.type === "promote_to_deal");
  assert.ok(promote, "Promote is offered");
  assert.equal(promote.mode, "ask", "a person's tap, never automatic");
  assert.equal(promote.status, "pending");
  assert.match(promote.closingDate, /^\d{4}-10-24$/);

  // Not yet signed: nothing to promote.
  _resetJobs();
  const s2 = fakeStore();
  s2.listOffers = store.listOffers;
  const { job: j2 } = await startReply({
    client, locationId: "LOC", saved: SAVED, store: s2, contactId: "c1", message: "Once the seller signs I'll send it over",
    deps: { draft: async () => ({ ...DRAFT, intent: "status_check", reply: "Sounds good, thanks!", summary: "Waiting on signatures." }) },
  });
  await settle();
  const d2 = await s2.getReplyDraft(j2.draftId);
  assert.equal((d2?.actions || []).some((a) => a.type === "promote_to_deal"), false);

  // "We're under contract" on an offer that was only sent: most likely the
  // other buyer — no Promote unless they say it's ours.
  _resetJobs();
  const s3 = fakeStore();
  s3.listOffers = async () => [{ id: "o1", contactId: "c1", address: "12 Elm St", status: "sent", cashAmount: 410000, sends: [{ ts: iso(86400000) }] }];
  const { job: j3 } = await startReply({
    client, locationId: "LOC", saved: SAVED, store: s3, contactId: "c1", message: "We're officially under contract!",
    deps: { draft: async () => ({ ...DRAFT, intent: "status_check", reply: "Congrats!", summary: "Under contract." }) },
  });
  await settle();
  assert.equal(((await s3.getReplyDraft(j3.draftId))?.actions || []).some((a) => a.type === "promote_to_deal"), false);
});

test("pressing Promote passes the closing date they named to the deal", async () => {
  const { runActions } = await import("./conversation-actions.js");
  const seen = [];
  const r = await runActions({ client: {}, locationId: "LOC", contactId: "c1", draft: { id: "d1", propertyAddress: "12 Elm St" },
    actions: [{ id: "a1", type: "promote_to_deal", mode: "ask", status: "pending", closingDate: "2026-10-24" }],
    deps: { promoteToDeal: async (args) => { seen.push(args); return { ok: true, address: "12 Elm St" }; } } });
  assert.equal(seen[0].closingDate, "2026-10-24");
  assert.ok(Array.isArray(r) || r, "ran");
});

/* ---------- a deal that fell through gets no check-ins (2026-10-03) ---------- */

// 5232 S Yakima (2026-10-03): the deal was marked fell through, and the
// check-in sweep still texted the listing side's transaction coordinator
// "following up on 5232 S Yakima, still moving forward on our end". The
// check-in carried the thread's spelling ("5232 S Yakima", no suffix, no
// offer id), so nothing tied it to the deal. Matt: no checking in with
// anybody about a deal that fell through.
const FELL_THROUGH = { id: "o9", locationId: "LOC", contactId: "agent1", address: "5232 South Yakima Avenue, Tacoma, Washington 98408",
  createdAt: iso(3 * 86400000), deal: { stage: "fell_through", investors: [], stageHistory: [{ stage: "fell_through", ts: iso(86400000) }] } };
const CHECKINS_ON = (() => {
  const s = structuredClone(STARTER_SAVED);
  s.conversationAi.parties.agent.followUp = { ...(s.conversationAi.parties.agent.followUp || {}), enabled: true };
  return s;
})();

test("a check-in about a deal that fell through is never drafted, even spelled the short way", async () => {
  _resetJobs();
  const store = fakeStore();
  store.listDeals = async () => [FELL_THROUGH];
  let drafted = false;
  const r = await startProactive({
    client: deadClient, locationId: "LOC", saved: CHECKINS_ON, store, contactId: "tc1", kind: "checkin_due", offer: null,
    subject: { address: "5232 S Yakima, Tacoma, WA", phrase: "", sourceKind: "unanswered" }, sendsEnabled: true,
    deps: { draft: async () => { drafted = true; return DRAFT; } },
  });
  assert.equal(r.job, null);
  assert.match(r.skipped || "", /fell through/);
  assert.equal(drafted, false);
});

test("a nudge on an offer row whose house is a fell-through deal is not drafted either", async () => {
  _resetJobs();
  const store = fakeStore();
  store.listDeals = async () => [FELL_THROUGH];
  const r = await startProactive({
    client: deadClient, locationId: "LOC", saved: CHECKINS_ON, store, contactId: "agent1", kind: "checkin_due",
    offer: { id: "o2", address: "5232 S Yakima Ave, Tacoma, WA 98408", status: "sent" }, subject: { address: "5232 S Yakima Ave" },
  });
  assert.match(r.skipped || "", /fell through/);
});

test("the same check-in is not stopped once the house is back under contract", async () => {
  _resetJobs();
  // A reply waiting in the outbox stops it at the next gate, before any model call.
  const store = fakeStore([{ ...openDraft(), contactId: "tc1", inbound: "Any update?" }]);
  store.listDeals = async () => [FELL_THROUGH, { id: "o10", locationId: "LOC", address: "5232 S Yakima Ave, Tacoma, WA 98408", createdAt: iso(3600000), deal: { stage: "under_contract", investors: [] } }];
  const r = await startProactive({
    client: deadClient, locationId: "LOC", saved: CHECKINS_ON, store, contactId: "tc1", kind: "checkin_due", offer: null,
    subject: { address: "5232 S Yakima, Tacoma, WA" },
  });
  assert.ok(r.blocked, r.skipped);
  assert.doesNotMatch(r.skipped || "", /fell through/);
});

// 1538 NW 61st St (2026-10-20): a minute after the house was promoted to a
// deal, the bot texted the listing agent "around the 840s to 890, just a
// first pass, not underwritten yet" — on a house we had signed the night
// before. No number goes to the listing side about a signed house.
test("a house we signed never gets a first-pass number", async () => {
  _resetJobs();
  const store = withTheirTake(fakeStore());
  const signed = { ...LANDED, status: "accepted", deal: { stage: "under_contract", investors: [] } };
  store.listOffers = async () => [signed];
  let drafted = false;
  const r = await startProactive({
    client: deadClient, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", kind: "realm_check", offer: signed, sendsEnabled: true,
    deps: { draft: async () => { drafted = true; return DRAFT; } },
  });
  assert.equal(r.job, null);
  assert.match(r.skipped || "", /under contract/);
  assert.equal(drafted, false);
});

test("a re-underwritten row on a signed house gets no first-pass number either", async () => {
  _resetJobs();
  const store = withTheirTake(fakeStore());
  store.listOffers = async () => [LANDED];
  store.listDeals = async () => [{ id: "deal1", locationId: "LOC", address: LANDED.address, createdAt: iso(3600000), deal: { stage: "under_contract", investors: [] } }];
  let drafted = false;
  const r = await startProactive({
    client: deadClient, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", kind: "realm_check", offer: LANDED, sendsEnabled: true,
    deps: { draft: async () => { drafted = true; return DRAFT; } },
  });
  assert.match(r.skipped || "", /under contract/);
  assert.equal(drafted, false);
});

test("a queued check-in to an agent about a deal that fell through since is dismissed, not sent", async () => {
  const { sendReplyDraft } = await import("./reply-agent.js");
  const { client, tags } = ghlStub();
  const store = fakeStore([{ id: "d1", locationId: "LOC", contactId: "tc1", status: "sending", channel: "sms", party: "agent", createdAt: iso(1000), flags: [],
    reply: "Following up on 5232 S Yakima, still moving forward on our end.", inbound: "", intent: "checkin_due",
    outbound: { kind: "checkin_due", offerId: null, address: "5232 S Yakima, Tacoma, WA" } }]);
  store.getOffer = async () => null;
  store.listDeals = async () => [FELL_THROUGH];
  const r = await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true, auto: true });
  assert.equal(r.skipped, "the deal on 5232 South Yakima Avenue fell through");
  const d = await store.getReplyDraft("d1");
  assert.equal(d.status, "dismissed");
  assert.match(d.flags.join(" "), /fell through — not sent/);
  assert.ok(tags.some(([m]) => m === "DELETE"), "the draft tag comes off");
});

/* ---------- they handed the write-up back to us (3418 Wetmore Ave, 2026-10-03) ---------- */

// "Write up whatever you like! You can call the listing broker." The
// agent thought we'd write our own offer and pointed us at someone else. The
// bot asked for the broker's number "to get the paperwork moving at 226k" — on
// past the misunderstanding. We aren't agents; whoever writes it is on their
// side, and the reply has to say so before it asks for anything else.
test("a reply that sails past an agent handing the write-up back to us is held", () => {
  const inboundMessage = "Write up whatever you like! 👍\n\nYou can call the listing broker Sam for better insight into his clients goals";
  const past = gate({ reply: "Appreciate the heads up. Can you send me Sam's number or email so we can get the paperwork moving?" }, { inboundMessage });
  assert.equal(past.ok, false);
  assert.match(past.flags.join(" · "), /handed the write-up back/);
  const clears = gate({ reply: "Thanks. Just so we're on the same page, we're not agents and don't have one on this, so we can't put it on NWMLS forms ourselves. Could you or Sam write it up for us to sign?" }, { inboundMessage });
  assert.doesNotMatch(clears.flags.join(" · "), /handed the write-up back/);
  for (const m of ["Submit your offer and we'll review it with the seller", "Have your agent send it over", "Who's your agent?"]) {
    assert.match(gate({ reply: "Sounds good, will do." }, { inboundMessage: m }).flags.join(" · "), /handed the write-up back/, m);
  }
  // Their own "I'll write it up" is the goal, not a hand-back.
  assert.doesNotMatch(gate({ reply: "Perfect, thank you!" }, { inboundMessage: "Great, I'll write it up tonight" }).flags.join(" · "), /handed the write-up back/);
});

// 9311 12th Pl SE (2026-10-04): the agent said the contract was fully
// executed while the Desk still asked for "PSA signed by both sides".
test("'fully executed' on a live deal ticks the checklist's PSA signed", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const ticks = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store: fakeStore(), contactId: "c1",
    message: "We are signed around - Authentisign should have sent you the fully executed contract. I'll forward it now for your file.",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "acceptance", propertyAddress: "9311 12th Pl SE, Lake Stevens, WA 98258", reply: "That's great, appreciate you getting it done." }),
      tickDealTask: async (a) => { ticks.push(a); return { ok: true, ticked: true, address: a.addressHint }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.deepEqual(ticks.map((t) => [t.contactId, t.taskId]), [["c1", "psa_signed"]]);
});

/* ---------- one buyer, one week; two deals, one text (2026-10-05) ---------- */

// Buck, 3511 NE 153rd St: two pulse checks, the deal, a walkthrough invite and
// "Last check" in eleven days. A buyer who has never written back hears from
// the machine once a week; anything over that waits and goes together.
const TWO_DEALS = {
  o1: { id: "o1", locationId: "LOC", address: "7034 South K Street, Tacoma, Washington 98408", calc: { inputs: { arv: 499000, repairs: 45000 } },
    snapshot: { subjectInfo: { beds: 3, baths: 1 } }, deal: { stage: "under_contract", contractPrice: 318000, assignmentFee: 11000 } },
  o2: { id: "o2", locationId: "LOC", address: "3511 Northeast 153rd Street, Lake Forest Park, Washington 98155", calc: { inputs: { arv: 849000, repairs: 200000 } },
    snapshot: { subjectInfo: { beds: 3, baths: 2 } }, deal: { stage: "under_contract", contractPrice: 400000, assignmentFee: 21000 } },
};
const dealText = (id, offerId, over = {}) => ({ ...openDraft(), id, status: "scheduled", party: "investor", intent: "blast_open", contactName: "Buck Taylor", inbound: "",
  reply: `Hey Buck, a deal (${offerId}).`, outbound: { kind: "blast_open", offerId, address: TWO_DEALS[offerId].address, variant: 0 },
  propertyAddress: TWO_DEALS[offerId].address, sendAt: new Date(Date.now() - 60000).toISOString(), ...over });
const limitStore = (drafts, settings = {}) => {
  const store = fakeStore(drafts);
  store.getOffer = async (id) => TWO_DEALS[id] || null;
  store.getOfferSettings = async () => ({ wholesaleFee: 30000, dispoAutopilot: { blastLink: "on_reply", ...settings } });
  store.listDatarooms = async () => [];
  store.setInvestorStatus = async () => {};
  return store;
};
const smsClient = () => {
  const calls = [];
  return { calls, client: { call: async (path, opts) => { calls.push([path, opts]); return { messageId: "m1", contact: { id: "c1", tags: [] } }; } } };
};

// Matt, 2026-10-21: send the deal to everyone who fits right away. It no
// longer waits for the buyer's week unless holdDealTexts is ticked.
test("a deal text to a buyer we texted two days ago goes now, and waits for their week only when deal texts are held", async () => {
  const pulse = { id: "p1", locationId: "LOC", contactId: "c1", status: "sent", party: "investor", intent: "buyer_pulse", inbound: "",
    outbound: { kind: "buyer_pulse" }, reply: "Hey Buck…", sentAt: new Date(Date.now() - 2 * 86400000).toISOString(), createdAt: new Date(Date.now() - 2 * 86400000).toISOString() };
  const now = limitStore([dealText("d1", "o1"), pulse]);
  const zero = smsClient();
  const went = await sendReplyDraft({ client: zero.client, store: now, locationId: "LOC", draftId: "d1", live: true, auto: true, readThread: async () => "" });
  assert.doesNotMatch(went.skipped || "", /weekly limit/);
  assert.equal(zero.calls.filter(([p]) => p === "/conversations/messages").length, 1, "the deal goes today");

  const held = { touchBudget: { holdDealTexts: true } };
  const store = limitStore([dealText("d1", "o1"), pulse], held);
  const { calls, client } = smsClient();
  const out = await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true, auto: true, readThread: async () => "" });
  assert.match(out.skipped || "", /weekly limit/);
  assert.equal(calls.filter(([p]) => p === "/conversations/messages").length, 0, "nothing went");
  const d = await store.getReplyDraft("d1");
  assert.equal(d.status, "scheduled");
  assert.ok(Date.parse(d.sendAt) >= Date.parse(pulse.sentAt) + 7 * 86400000 - 60000, d.sendAt);
  assert.match(d.flags.join(" · "), /waits for this buyer's weekly limit/);

  // A person pressing Send is a person deciding.
  const store2 = limitStore([dealText("d1", "o1", { status: "draft" }), pulse], held);
  const two = smsClient();
  await sendReplyDraft({ client: two.client, store: store2, locationId: "LOC", draftId: "d1", live: true, readThread: async () => "" });
  assert.equal(two.calls.filter(([p]) => p === "/conversations/messages").length, 1);

  // The limit switched off, nothing is held either.
  const store3 = limitStore([dealText("d1", "o1"), pulse], { touchBudget: { enabled: false, holdDealTexts: true } });
  const three = smsClient();
  await sendReplyDraft({ client: three.client, store: store3, locationId: "LOC", draftId: "d1", live: true, auto: true, readThread: async () => "" });
  assert.equal(three.calls.filter(([p]) => p === "/conversations/messages").length, 1);
});

// Matt, 2026-10-21: a "stop bot" tag put on a buyer after their deal text
// was queued still let it go by itself.
test("a queued deal text to a buyer tagged stop bot since waits for you instead of sending", async () => {
  const store = limitStore([dealText("d1", "o1")]);
  const calls = [];
  const client = { call: async (path, opts) => { calls.push([path, opts]); return { messageId: "m1", contact: { id: "c1", tags: ["investor", "Stop Bot"] } }; } };
  const out = await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true, auto: true, readThread: async () => "" });
  assert.match(out.skipped || "", /bot is off for this contact \(tag: stop bot\)/);
  assert.equal(calls.filter(([p]) => p === "/conversations/messages").length, 0, "nothing went");
  const d = await store.getReplyDraft("d1");
  assert.equal(d.status, "draft");
  assert.equal(d.sendAt, null);
  assert.equal(d.autoSend.reason, "bot is off for this contact (tag: stop bot) — it waits for you");

  // A person pressing Send is a person deciding.
  const store2 = limitStore([dealText("d1", "o1", { status: "draft" })]);
  const two = [];
  const client2 = { call: async (path, opts) => { two.push([path, opts]); return { messageId: "m1", contact: { id: "c1", tags: ["stop bot"] } }; } };
  await sendReplyDraft({ client: client2, store: store2, locationId: "LOC", draftId: "d1", live: true, readThread: async () => "" });
  assert.equal(two.filter(([p]) => p === "/conversations/messages").length, 1);
});

test("two queued deal texts to one buyer leave as one text and both deals count as sent", async () => {
  const later = new Date(Date.now() + 3 * 86400000).toISOString();
  const store = limitStore([dealText("d1", "o1"), dealText("d2", "o2", { sendAt: later, createdAt: iso(500) })]);
  const { calls, client } = smsClient();
  await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true, auto: true, readThread: async () => "" });
  const sent = calls.filter(([p]) => p === "/conversations/messages");
  assert.equal(sent.length, 1, "one text");
  const sms = sent[0][1].body.message;
  assert.match(sms, /^Hey Buck, got two under contract right now\./, sms);
  assert.match(sms, /7034 South K Street in Tacoma, 3bd 1ba: buyer price 329k/);
  assert.match(sms, /And 3511 Northeast 153rd Street in Lake Forest Park, 3bd 2ba: buyer price 421k, ARV around 849k, rehab about 200k\./);
  assert.doesNotMatch(sms, /heavy|https?:/);
  const d1 = await store.getReplyDraft("d1");
  const d2 = await store.getReplyDraft("d2");
  assert.equal(d1.status, "sent");
  assert.deepEqual(d1.outbound.bundle.map((b) => b.offerId), ["o1", "o2"]);
  assert.equal(d1.blastWithoutLink, true);
  assert.equal(d2.status, "superseded");
  assert.equal(d2.combinedInto, "d1");
  assert.match(d2.flags.join(" "), /went out together with 7034 South K Street/);
  const blasts = (await store.listContactEvents("LOC", "c1", { types: ["blast_sent"] })).map((e) => e.offerId).sort();
  assert.deepEqual(blasts, ["o1", "o2"], "both deals know this buyer has them");
});

test("a buyer who answers a two-deal text about one of them gets that one's link", async () => {
  _resetJobs();
  const { client } = ghlStub();
  client.call = ((orig) => async (path, opts) => {
    if (/^\/contacts\/c1$/.test(path)) return { contact: { id: "c1", firstName: "Alex", lastName: "Buyer", tags: ["investor"] } };
    return orig(path, opts);
  })(client.call);
  const both = { ...sentWithoutLink(), outbound: { kind: "blast_open", offerId: "o1", address: "7034 South K Street, Tacoma, Washington 98408",
    bundle: [{ offerId: "o1", address: "7034 South K Street, Tacoma, Washington 98408" }, { offerId: "o2", address: "3511 Northeast 153rd Street, Lake Forest Park, Washington 98155" }] } };
  const store = fakeStore([both]);
  const saved = { ...SAVED, conversationAi: { enabled: true, parties: { investor: { autoSend: { enabled: true, intents: ["interested"] } } } } };
  const invites = [];
  const { job } = await startReply({ client, locationId: "LOC", saved, store, contactId: "c1", message: "send me the lake forest park one", channel: "sms", sendsEnabled: true,
    deps: {
      draft: async () => ({ ...DRAFT, intent: "interested", confidence: "high", reply: "Here you go.", propertyAddress: "3511 NE 153rd St", counterAmount: 0 }),
      dataroomInviteGuard: async () => ({ ok: false, reason: "" }),
      issueDataroomInvite: async (a) => { invites.push(a); return { sent: true, address: a.addressHint }; },
    } });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(invites[0]?.addressHint, "3511 Northeast 153rd Street, Lake Forest Park, Washington 98155");
});

/* ---------- a deal text waiting for the buyer's week (review, 2026-10-05) ---------- */

test("a deal text waiting for the buyer's week survives their text about another deal", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["investor-active"]);
  const later = new Date(Date.now() + 4 * 86400000).toISOString();
  const store = limitStore([dealText("d1", "o2", { sendAt: later })]);
  store.listDeals = async () => [];
  const { job } = await startReply({ client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "not for me, too far south",
    deps: { draft: async () => ({ ...INVESTOR_DRAFT, intent: "passing", reply: "Understood, thanks.", propertyAddress: "" }) } });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal((await store.getReplyDraft("d1")).status, "scheduled", "the queued deal text still goes");

  // An opt-out still ends everything.
  _resetJobs();
  const store2 = limitStore([dealText("d1", "o2", { sendAt: later })]);
  store2.listDeals = async () => [];
  const two = await startReply({ client, locationId: "LOC", saved: SAVED, store: store2, contactId: "c1", message: "stop texting me",
    deps: { draft: async () => ({ ...INVESTOR_DRAFT, intent: "opt_out", reply: "", propertyAddress: "" }) } });
  await settle();
  assert.notEqual((await store2.getReplyDraft("d1")).status, "scheduled");
  assert.ok(two.job);
});

test("a deal text you've texted them around since waits for you instead of being binned", async () => {
  const threeDays = new Date(Date.now() - 3 * 86400000).toISOString();
  const store = limitStore([dealText("d1", "o1", { createdAt: threeDays })]);
  const { calls, client } = smsClient();
  const yesterday = new Date(Date.now() - 86400000);
  const line = `[${yesterday.toISOString().slice(0, 10)} ${yesterday.toISOString().slice(11, 16)}] US sms: hey, call me when you get a sec`;
  const out = await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true, auto: true, readThread: async () => line });
  assert.equal(out.held, true, JSON.stringify(out));
  assert.equal(calls.filter(([p]) => p === "/conversations/messages").length, 0);
  const d = await store.getReplyDraft("d1");
  assert.equal(d.status, "draft");
  assert.match(d.autoSend.reason, /you've texted them yourself since/);
});

test("the combined text leaves out a house you stopped the bot on", async () => {
  const later = new Date(Date.now() + 3 * 86400000).toISOString();
  const store = limitStore([dealText("d1", "o1"), dealText("d2", "o2", { sendAt: later, createdAt: iso(500) })]);
  store.events.set("LOC|c1", [{ type: "drive_stopped", offerId: "o2", at: new Date(Date.now() - 3600000).toISOString(), data: {} }]);
  const { calls, client } = smsClient();
  await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true, auto: true, readThread: async () => "" });
  const sms = calls.find(([p]) => p === "/conversations/messages")[1].body.message;
  assert.doesNotMatch(sms, /153rd/, sms);
  assert.match(sms, /7034 South K Street/);
  assert.equal((await store.getReplyDraft("d2")).status, "scheduled", "left waiting, untouched");
});

test("a deal carried in the combined text is claimed before the send, and goes back if the send fails", async () => {
  const later = new Date(Date.now() + 3 * 86400000).toISOString();
  const store = limitStore([dealText("d1", "o1"), dealText("d2", "o2", { sendAt: later, createdAt: iso(500) })]);
  let seenDuringSend = null;
  const client = { call: async (path) => {
    if (path === "/conversations/messages") { seenDuringSend = (await store.getReplyDraft("d2")).status; throw new Error("carrier said no"); }
    return { contact: { id: "c1", tags: [] } };
  } };
  await assert.rejects(() => sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true, auto: true, readThread: async () => "" }), /carrier said no/);
  assert.equal(seenDuringSend, "sending", "an overlapping tick sees it taken");
  const d2 = await store.getReplyDraft("d2");
  assert.equal(d2.status, "scheduled");
  assert.equal(d2.combinedInto, undefined);
});

/* ---------- the machine's own texts stop at 5pm (Matt, 2026-10-05) ---------- */

import { scheduleFor } from "./reply-agent.js";
import { normalizeConversationAi as normalizeAi } from "./shared/conversation-ai.js";
import { zonedParts as wall } from "./conversation-scheduler.js";
test("a check-in started at noon goes before 5pm Pacific; a reply at 7pm still goes tonight", () => {
  const cfg = normalizeAi({ autoSend: { quietHours: { start: "08:00", end: "21:00", timeZone: "America/Los_Angeles" } } });
  const pacific = (iso) => wall(Date.parse(iso), "America/Los_Angeles");
  const noon = Date.parse("2026-10-06T19:00:00Z");   // Tuesday noon
  for (const r of [0, 0.5, 0.99]) {
    const p = pacific(scheduleFor({ config: cfg, now: noon, kind: "agent_pulse", random: () => r }));
    assert.ok(p.d === 6 && p.hh >= 12 && p.hh < 17, JSON.stringify(p));
  }
  // A float (machine-started, not spread) at 7pm waits for the morning too.
  const seven = Date.parse("2026-10-06T02:00:00Z");   // Monday 7pm
  const f = pacific(scheduleFor({ config: cfg, now: seven, kind: "realm_check", random: () => 0 }));
  assert.ok(f.d === 6 && f.hh >= 8 && f.hh < 17, JSON.stringify(f));
  // A reply to their text keeps the evening.
  const reply = pacific(scheduleFor({ config: cfg, now: seven, intent: "question", replyLength: 40, random: () => 0 }));
  assert.ok(reply.d === 5 && reply.hh === 19, JSON.stringify(reply));
});

/* ---------- the float: how we got there, a range, one question (2026-10-07) ---------- */

import { outboundDescriptor, realmFloats, floatGate } from "./reply-agent.js";
import { outboundOpening } from "./conversation-prompt.js";
import { SETUP_QUESTIONS } from "./shared/conversation-ai.js";
import { mathAllowedAmounts, offerMath } from "./shared/offer-breakdown.js";

const floatOffer = () => {
  const calc = calculateOffers({ address: "12 Elm St, Renton, WA 98056", arv: 500000, repairs: 50000 }, { underwriteMode: "mao", maoPctOfArv: 75, wholesaleFee: 30000 });
  return { id: "o1", address: "12 Elm St, Renton, WA 98056", contactId: "c1", cashAmount: calc.offers.cash.amount, calc, status: "new", createdAt: iso(1000),
    autoUnderwrite: { passed: true, compsUsed: 5 } };
};
const savedWith = (rc) => ({ ...STARTER_SAVED, conversationAi: { ...STARTER_SAVED.conversationAi,
  parties: { ...STARTER_SAVED.conversationAi.parties, agent: { ...STARTER_SAVED.conversationAi.parties.agent,
    realmCheck: { ...(STARTER_SAVED.conversationAi.parties.agent.realmCheck || {}), enabled: true, ...rc } } } } });

test("the float says how we got there, a range topped by our number, and one setup question — when switched on", () => {
  const offer = floatOffer();
  const off = outboundDescriptor({ kind: "realm_check", offer, subject: null, saved: savedWith({}), dossier: null });
  assert.equal(off.math, undefined);
  assert.equal(off.range, undefined);
  assert.equal(off.question, undefined);

  const on = savedWith({ withMath: true, range: { enabled: true, pct: 5 }, setupQuestion: { enabled: true } });
  const d = outboundDescriptor({ kind: "realm_check", offer, subject: null, saved: on, dossier: null });
  assert.equal(d.math.line, "we base it on 69% of the 500k it's worth fixed up, less 50k of rehab work; the rest is 38k to buy and resell, 26k of lender holding costs, and our profit and risk margin");
  assert.equal(d.math.hidden, 91217);
  assert.equal(d.range.words, "the 280s to 295");
  assert.ok(SETUP_QUESTIONS[d.question.key]);
  const text = outboundOpening(d);
  assert.ok(text.includes(d.math.line) && text.includes('"the 280s to 295"') && text.includes(d.question.text), text);
  assert.match(text, /never a figure on profit and risk/);
  assert.match(text, /under 340 characters/);
  assert.doesNotMatch(text, /Don't volunteer the math/);

  // A re-quote is their numbers already: none of it.
  const rq = outboundDescriptor({ kind: "realm_check", offer, subject: { requote: true }, saved: on, dossier: null });
  assert.equal(rq.math ?? rq.range ?? rq.question, undefined);
  // They gave us their read: the float is tied to theirs, never our math.
  const theirs = outboundDescriptor({ kind: "realm_check", offer, subject: null, saved: on, dossier: { have: { arv: { value: 520000 } } } });
  assert.equal(theirs.math, undefined);
  assert.equal(theirs.range.words, "the 280s to 295");
  assert.notEqual(theirs.question?.key, "their_read", "and never asks what they already told us");
});

test("a float of the 280s to 295 with our math passes the gate; the bottom on its own never does", () => {
  const offer = floatOffer();
  const reply = "Ran 12 Elm: we base it on about 69% of the 500 it's worth fixed up, less 50 of work; the rest is about 38 to buy and resell, " +
    "26 to hold it 5 months, our profit and risk, so the 280s to 295. If that's in the ballpark, anything I won't see in the photos?";
  const base = { party: "agent", ourAmount: 295000, hiddenAmounts: [91217], ranges: [{ low: 280000, high: 295000 }],
    allowedAmounts: [295000, 294000, 290000, 280000, ...mathAllowedAmounts(offerMath(offer))] };
  const draft = (r) => ({ intent: "realm_check", confidence: "high", needsHuman: false, propertyAddress: "12 Elm St", reply: r });
  assert.deepEqual(evaluateReplyGates({ ...base, draft: draft(reply) }).flags, []);
  for (const alone of ["We could probably do 280 on 12 Elm St.", "Best case 280k on 12 Elm."]) {
    assert.ok(evaluateReplyGates({ ...base, draft: draft(alone) }).flags.some((f) => /bottom of the range we floated/.test(f)), alone);
  }
  // Above the top is above our number, range or not.
  assert.ok(evaluateReplyGates({ ...base, draft: draft("we'd be in the 290s to 310 on 12 Elm St") }).flags.some((f) => /above our/.test(f)));
});

test("a range that went out is remembered on the offer, and only when the text still says it", async () => {
  const mk = (id) => ({ ...openDraft(), id, party: "agent", intent: "realm_check", reply: "On 12 Elm we'd land in the 280s to 295. In the ballpark?",
    outbound: { kind: "realm_check", offerId: "o1", address: "12 Elm St", amount: 295000, range: { low: 280000, high: 295000, step: 10000 } } });
  const store = fakeStore([mk("d1"), mk("d2")]);
  const offers = new Map([["o1", { ...floatOffer(), proactive: { realmCheckAt: iso(500) } }]]);
  store.getOffer = async (id) => offers.get(id) || null;
  store.updateOffer = async (id, doc) => { offers.set(id, doc); return true; };
  const client = { call: async () => ({ messageId: "m1" }) };
  await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true });
  const { at, ...range } = offers.get("o1").proactive.range;
  assert.deepEqual(range, { low: 280000, high: 295000, step: 10000 });
  assert.ok(at);
  assert.ok(offers.get("o1").proactive.realmCheckAt, "the float's own stamp is kept");

  // Edited down to a single number before it went: no range to remember.
  offers.set("o1", { ...floatOffer(), proactive: { realmCheckAt: iso(500) } });
  await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d2", text: "On 12 Elm we'd be around 295ish. In the ballpark?", live: true });
  assert.equal(offers.get("o1").proactive.range, undefined);
});

// Matt, 2026-10-13: a number we texted counts as Sent, so the card goes to
// Offer Out. The drafted-at stamp (proactive.realmCheckAt) isn't enough — a
// float can sit unsent for days — so the send itself stamps the offer.
test("a number texted to the agent marks the offer floated when it actually goes, not when it was drafted", async () => {
  const d = { ...openDraft(), id: "d1", party: "agent", intent: "realm_check", reply: "On 12 Elm we could likely do around 295ish. In the ballpark?",
    outbound: { kind: "realm_check", offerId: "o1", address: "12 Elm St", amount: 295000 } };
  const store = fakeStore([d]);
  const offers = new Map([["o1", { ...floatOffer(), proactive: { realmCheckAt: iso(500) } }]]);
  store.getOffer = async (id) => offers.get(id) || null;
  store.updateOffer = async (id, doc) => { offers.set(id, doc); return true; };
  assert.equal(offers.get("o1").floatSentAt, undefined);
  await sendReplyDraft({ client: { call: async () => ({ messageId: "m1" }) }, store, locationId: "LOC", draftId: "d1", live: true });
  assert.ok(offers.get("o1").floatSentAt, "the offer knows our number went");
  assert.equal(offers.get("o1").proactive.range, undefined, "no range was floated");
});

// "285 works" after we floated "the 280s to 295" (2026-10-07). Under our
// number, so not a counter; a number of theirs, so not a yes to ours. A
// person decides: the letter at our number and a revise to theirs are both
// offered, neither goes by itself, and nothing files it as countered.
test("285 after a 280s–295 float waits for you with revise-to-285 and send-at-295, never as a counter", async () => {
  for (const intent of ["counter", "realm_yes", "acceptance"]) {
    _resetJobs();
    const { client } = ghlStubFor(["agent"]);
    const store = fakeStore();
    const offer = { ...LANDED, cashAmount: 295000, status: "new", createdAt: iso(5000),
      proactive: { realmCheckAt: iso(3000), range: { low: 280000, high: 295000, step: 10000, at: iso(3000) } } };
    store.listOffers = async () => [offer];
    store.getOffer = async () => offer;
    const realm = [];
    const { job } = await startReply({
      client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: "285 works for my seller, can you write it there?",
      deps: {
        draft: async () => ({ ...DRAFT, intent, counterAmount: intent === "counter" ? 285 : 0, reply: "Great, I'll get that over to you.", propertyAddress: "12 Elm St" }),
        setOfferRealm: async (args) => { realm.push(args); return { ok: true, address: "12 Elm St, Renton, WA 98056", answer: "yes" }; },
        markOfferAgreed: async () => { throw new Error("nothing agrees a price here"); },
      },
    });
    await settle();
    assert.equal(job.status, "done", job.error);
    const d = await store.getReplyDraft(job.draftId);
    assert.equal(d.intent, "realm_yes", intent);
    assert.equal(d.autoSend?.decided, false, intent);
    assert.match(d.autoSend?.reason || "", /they named \$285,000 inside the range we floated/, intent);
    assert.equal(realm.length, 0, `${intent}: no realm yes is recorded at our number`);
    const byType = (t) => d.actions.find((x) => x.type === t);
    assert.equal(byType("revise_offer_to_counter")?.amount, 285000, intent);
    assert.equal(byType("revise_offer_to_counter")?.mode, "ask");
    for (const t of ["send_offer", "mark_offer_realm_yes"]) {
      const x = byType(t);
      if (x) assert.equal(x.mode, "ask", `${intent}: ${t} waits`);
    }
    assert.ok(!d.actions.some((x) => x.type === "mark_offer_countered" && x.status === "done"), `${intent}: never filed as countered`);
  }
});

test("a plain yes to the range sends at our number, and a number above it is still a counter", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const offer = { ...LANDED, cashAmount: 295000, status: "new", createdAt: iso(5000),
    proactive: { realmCheckAt: iso(3000), range: { low: 280000, high: 295000, step: 10000, at: iso(3000) } } };
  store.listOffers = async () => [offer];
  store.getOffer = async () => offer;
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: "yeah that works, send it over",
    deps: { draft: async () => ({ ...DRAFT, intent: "realm_yes", reply: "Great, sending it over today.", propertyAddress: "12 Elm St" }),
      setOfferRealm: async () => ({ ok: true, address: "12 Elm St, Renton, WA 98056", answer: "yes" }) },
  });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.doesNotMatch(d.autoSend?.reason || "", /inside the range we floated/);
  assert.ok(!d.actions.some((x) => x.type === "revise_offer_to_counter"));
});

import { releaseForAudit } from "./reply-agent.js";
test("the nightly audit never releases their number inside our range as a holding reply", () => {
  const auto = { send: false, code: "in_range", reason: "needs a person: they named $285,000 inside the range we floated" };
  const out = releaseForAudit({ auto, gate: { ok: true, flags: [] }, draft: { intent: "realm_yes", reply: "Great, I'll get that over to you.", needsHuman: false }, deps: { releaseHeld: true } });
  assert.equal(out.send, false);
  assert.equal(out.code, "in_range");
});

import { previewProactive } from "./reply-agent.js";
test("a float preview carries the range, our math and one question, and writes nothing", async () => {
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const offer = floatOffer();
  store.listOffers = async () => [offer];
  let seen;
  const before = store.rows.size;
  const p = await previewProactive({
    client, locationId: "LOC", store, contactId: "c1", kind: "realm_check", offer,
    saved: savedWith({ withMath: true, range: { enabled: true, pct: 5 }, setupQuestion: { enabled: true, ask: ["hidden_issues"] } }),
    deps: { draft: async (args) => { seen = args.outbound; return { ...DRAFT, intent: "realm_check", reply: "Ran 12 Elm: we base it on about 69% of the 500 it's worth fixed up, less 50 of work; the rest is about 38 to buy and resell, 26 to hold it 5 months, our profit and risk, so the 280s to 295. If that's in the ballpark, anything I won't see in the photos?" }; } },
  });
  assert.equal(seen.range.words, "the 280s to 295");
  assert.match(seen.math.line, /^we base it on 69%/);
  assert.equal(seen.question.key, "hidden_issues");
  assert.equal(p.held, false, p.flags.join("; "));
  assert.equal(store.rows.size, before, "nothing filed in the outbox");
});

/* ---------- the float fits, and says only what's ours (preview, 2026-10-07) ---------- */

// 14959 22nd Ave SW: offer 686,610, the range topped at 686 — and the gate
// held "686" as a number not in the offer book.
test("the top of a range we float is our number, so the gate lets it through", () => {
  const calc = calculateOffers({ address: "14959 22nd Ave SW, Burien, WA", arv: 1115000, repairs: 140000 }, { underwriteMode: "mao", maoPctOfArv: 75, wholesaleFee: 30000, });
  const offer = { id: "o7", address: "14959 22nd Ave SW, Burien, WA", contactId: "c1", cashAmount: 686610, calc: { ...calc, inputs: { ...calc.inputs, priceOverride: 686610 } }, status: "new", createdAt: iso(1000) };
  const outbound = outboundDescriptor({ kind: "realm_check", offer, subject: null, saved: savedWith({ range: { enabled: true, pct: 5 } }), dossier: null });
  assert.equal(outbound.range.words, "the 650s to 686");
  const allowed = [...new Set([686610, 687000, 685000, 680000, 650000, ...[outbound.range.low, outbound.range.high]])];
  const g = evaluateReplyGates({ draft: { intent: "realm_check", confidence: "high", needsHuman: false, reply: "Off the top of my head we'd be somewhere around the 650s to 686 on 14959 22nd. If that's in the ballpark, any other offers in yet?" },
    party: "agent", ourAmount: 686610, ranges: [outbound.range], allowedAmounts: allowed });
  assert.deepEqual(g.flags, []);
  assert.ok(realmFloats({ offer, outbound }).includes(686000), "the realm check's own floats carry the top");
});

// 825 Livingston Bay Shore Dr: a 450K offer on a 1.19M ARV (capped well under
// our formula) floated "we base it on about 44%". Too far under our usual
// number to explain without inviting "why so low?" — no math, range and
// question still go.
test("an offer far under our formula floats without the math", () => {
  const calc = calculateOffers({ address: "825 Livingston Bay Shore Dr", arv: 1192000, repairs: 71000, priceOverride: 450000 }, { underwriteMode: "mao", maoPctOfArv: 75, wholesaleFee: 30000 });
  const offer = { id: "o8", address: "825 Livingston Bay Shore Dr", contactId: "c1", cashAmount: 450000, calc, status: "new", createdAt: iso(1000) };
  const d = outboundDescriptor({ kind: "realm_check", offer, subject: null, saved: savedWith({ withMath: true, range: { enabled: true, pct: 5 }, setupQuestion: { enabled: true } }), dossier: null });
  assert.equal(d.math, undefined);
  assert.equal(d.range.words, "the 420s to 450");
  assert.ok(d.question);
});

// 1731 Stephen St and 3837 Driftwood Dr came back at 308 and 305 characters
// and were held as too long for a text.
test("with all three on, the float's math line is short and the prompt leaves out the terms", () => {
  const on = savedWith({ withMath: true, range: { enabled: true, pct: 5 }, setupQuestion: { enabled: true } });
  const d = outboundDescriptor({ kind: "realm_check", offer: floatOffer(), subject: null, saved: on, dossier: null });
  assert.equal(d.math.line, "we base it on 69% of the 500k it's worth fixed up, less 50k of rehab work; the rest is 38k to buy and resell, 26k of lender holding costs, and our profit and risk margin");
  assert.ok(d.math.line.length <= 175, String(d.math.line.length));
  const text = outboundOpening(d);
  assert.doesNotMatch(text, /As-is and a quick close/);
  assert.match(text, /under 340 characters/);
});

// Matt, 2026-10-07, on the Queen St preview: "add a slight bit more context" —
// k on the figures, "rehab work", "lender holding costs", "profit and risk
// margin". That runs past 300 characters, so a float carrying the math may
// run to 340 (three segments); every other text keeps the configured limit.
const QUEEN = "Underwriting's back on Queen: we base it on 72% of the 1.1M it's worth fixed up, less 90k of rehab work; the rest is 85k to buy and resell, 55k of lender holding costs, and our profit and risk margin. Landing in the 670s to 706. If that's in the ballpark, any other offers in on it yet, and what's the seller's timeline?";

test("the float's math reads the way Matt wrote it, with k on the figures", () => {
  const on = savedWith({ withMath: true, range: { enabled: true, pct: 5 }, setupQuestion: { enabled: true } });
  const d = outboundDescriptor({ kind: "realm_check", offer: floatOffer(), subject: null, saved: on, dossier: null });
  assert.equal(d.math.line, "we base it on 69% of the 500k it's worth fixed up, less 50k of rehab work; the rest is 38k to buy and resell, 26k of lender holding costs, and our profit and risk margin");
  assert.match(outboundOpening(d), /under 340 characters/);
});

test("Matt's Queen St float passes the gate at its length, and a reply still keeps the 300 limit", () => {
  const calc = calculateOffers({ address: "909 Queen St", arv: 1102000, repairs: 90000 }, { underwriteMode: "mao", maoPctOfArv: 75, wholesaleFee: 30000 });
  const offer = { id: "q1", address: "909 Queen St, Mount Vernon, WA", contactId: "c1", cashAmount: calc.offers.cash.amount, calc, status: "new", createdAt: iso(1000) };
  const on = savedWith({ withMath: true, range: { enabled: true, pct: 5 }, setupQuestion: { enabled: true } });
  const outbound = outboundDescriptor({ kind: "realm_check", offer, subject: null, saved: on, dossier: null });
  assert.ok(QUEEN.length > 300 && QUEEN.length <= 340, String(QUEEN.length));
  const style = { maxSmsChars: 300, noDollarSigns: true };
  const g = floatGate({ offer, outbound, style, amounts: [] })({ intent: "realm_check", confidence: "high", needsHuman: false, propertyAddress: "909 Queen St", reply: QUEEN });
  assert.deepEqual(g.flags, []);
  const reply = evaluateReplyGates({ draft: { intent: "question", confidence: "high", needsHuman: false, reply: QUEEN }, party: "agent", style, allowedAmounts: [] });
  assert.ok(reply.flags.some((f) => /too long/.test(f)), "a reply is held over 300 as before");
});

/* ---------- the first text is an icebreaker (shared/flip-read.js) ---------- */

// Matt, 2026-10-08: on Oct 6–8, 159 of 505 agent replies started an
// underwrite, most on the house our first text opened with, on answers like
// "Cosmetic fixer". Agents sell; one short question first.
import { QUALIFY_ASK_RX } from "./shared/flip-read.js";
const ICE = "48 Cedar Hollow Rd, Shelton, WA 98584";
const QUALIFY_SAVED = { ...STARTER_SAVED, conversationAi: { ...STARTER_SAVED.conversationAi,
  parties: { ...STARTER_SAVED.conversationAi.parties, agent: { ...STARTER_SAVED.conversationAi.parties.agent, qualifyFirst: { enabled: true } } } } };
async function iceStore(sent = []) {
  const store = fakeStore(sent);
  await store.appendContactEvents("LOC", "c1", [{ type: "outreach_sent", party: "agent", at: iso(2 * 86400000), address: ICE, source: "conversation" }]);
  return store;
}
function threadClient(lines) {
  const base = ghlStubFor(["agent"]);
  const t0 = Date.now();
  return { call: async (p, o = {}) => {
    if (p.startsWith("/conversations/search")) return { conversations: [{ id: "cv1" }] };
    if (p.startsWith("/conversations/cv1/messages")) return { messages: { messages: lines.map(([dir, body], i) => ({
      messageType: "TYPE_SMS", direction: dir, dateAdded: new Date(t0 - (lines.length - i) * 3600000).toISOString(), body })), nextPage: false } };
    return base.client.call(p, o);
  } };
}
const OPENER = "Hi Sam, came across your listing at 48 Cedar Hollow Rd. Is this one a bit of a project, or pretty turnkey?";
async function replyTo(message, { saved = QUALIFY_SAVED, intent = "deal_available", address = ICE, lines = [["outbound", OPENER]], sent = [],
  reply = "Good to know. I'll run the numbers with underwriting today and get back to you.", houses, extra = {} } = {}) {
  _resetJobs();
  const store = await iceStore(sent);
  const uw = [];      // houses the conversation is pursuing
  const logged = [];  // houses only written down for Matt (logOnly)
  const { job } = await startReply({
    client: threadClient(lines), locationId: "LOC", saved, store, contactId: "c1", sendsEnabled: true, message,
    deps: {
      draft: async () => ({ ...DRAFT, intent, confidence: "high", needsHuman: false, propertyAddress: address, reply,
        ...(houses ? { houses } : {}), ...extra }),
      startUnderwrite: async (args) => { (args.logOnly ? logged : uw).push(args); return { job: { id: "uw-q" } }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  return { d: await store.getReplyDraft(job.draftId), uw, logged, store };
}

test("an agent who calls the first-text house a 'cosmetic fixer' gets one question, not an underwrite", async () => {
  const { d, uw, store } = await replyTo("Cosmetic fixer");
  assert.equal(uw.length, 0, "no credits on a sales line");
  assert.match(d.reply, QUALIFY_ASK_RX);
  assert.doesNotMatch(d.reply, /run the numbers|underwriting/, "no promise of a number");
  assert.equal(d.qualify.stage, "ask");
  assert.equal(d.autoSendable, true, `the question sends itself: ${JSON.stringify(d.flags)}`);
  assert.deepEqual(tierOneActions(d.actions).map((a) => a.type), [], "not Tier 1 yet");
  const set = (await store.listContactEvents("LOC", "c1")).find((e) => e.type === "subject_property_set");
  assert.ok(!set || set.data?.qualifying === "ask", "the app's Tier 1 leaves it out while we ask");
});

test("when the bot's own reply already asks how rough the house is, its words go instead of the scripted question", async () => {
  const own = "Cosmetic by whose standards, ha. Is it roof and systems too, or really just paint?";
  const { d, uw } = await replyTo("Cosmetic fixer", { reply: own });
  assert.equal(d.reply, own);
  assert.equal(d.qualify.stage, "ask", "still our one question on the draft");
  assert.equal(uw.length, 0, "and still no underwrite");
});

test("a good reply isn't left unsent because it opened on 'Sounds good'", async () => {
  const { d } = await replyTo("I'll send you the list tomorrow", { intent: "question", address: "", reply: "Sounds good, whenever you get to it." });
  assert.match(d.reply, /^Whenever you get to it\./);
  assert.ok(!(d.flags || []).some((f) => /stock opener/.test(f)), JSON.stringify(d.flags));
});

test("an agent who volunteers that the foundation has settled gets underwritten right away", async () => {
  const { d, uw } = await replyTo("Post and block foundation, one corner has settled and the floors are uneven");
  assert.equal(uw.length, 1);
  assert.equal(d.qualify.stage, "qualified");
});

test("a vague answer to our question is a polite pass that asks what else they have, on or off market", async () => {
  const { d, uw } = await replyTo("Mostly paint and floors, seller just wants list", {
    lines: [["outbound", OPENER], ["inbound", "Cosmetic fixer"], ["outbound", "Good to know. Is it big-ticket stuff like roof, foundation or systems, or more paint and flooring? And what's got the seller selling?"]],
  });
  assert.equal(uw.length, 0);
  assert.equal(d.intent, "investor_open");
  assert.equal(d.qualify.stage, "pass");
  assert.equal(d.autoSendable, true, `the pass sends itself: ${JSON.stringify(d.flags)}`);
  assert.match(d.reply, /off-market/);
});

test("a real answer to our question underwrites", async () => {
  const { d, uw } = await replyTo("Roof is shot and the kitchen is original. Seller inherited it.", {
    sent: [{ id: "q1", locationId: "LOC", contactId: "c1", status: "sent", createdAt: iso(3600000), reply: "…", qualify: { stage: "ask", address: ICE } }],
  });
  assert.equal(uw.length, 1);
  assert.equal(d.qualify.stage, "qualified");
});

test("'come take a look' at the first-text house gets our question, not a showing or a number", async () => {
  const { d, uw } = await replyTo("You should come take a look!", { intent: "wants_walkthrough" });
  assert.equal(uw.length, 0);
  assert.match(d.reply, QUALIFY_ASK_RX);
  assert.equal(d.intent, "deal_available");
});

test("a house the agent brings up themselves underwrites right away", async () => {
  const { uw } = await replyTo("Got another one, 77 Birch Ln Everett, needs some work", { intent: "new_property", address: "77 Birch Ln, Everett, WA 98201" });
  assert.equal(uw.length, 1);
});

test("with qualify-first off, the first-text house underwrites as before", async () => {
  const { d, uw } = await replyTo("Cosmetic fixer", { saved: STARTER_SAVED });
  assert.equal(uw.length, 1);
  assert.equal(d.qualify, undefined);
});

/* ---------- an agent names other houses, without the house number (2026-10-13) ---------- */

// A listing agent we'd passed on (the first-text house) wrote back with two
// more of theirs: one on a street in town and a triplex on another,
// each with an asking price. No house numbers. The reply read it as more talk about the first-text house and
// sent the canned "keep me in mind" line; neither house was kept, and
// nobody asked where they are.
const PASSED_ICE = [{ id: "p1", locationId: "LOC", contactId: "c1", status: "sent", createdAt: iso(3600000), reply: "…", qualify: { stage: "pass", address: ICE } }];
const TWO_MORE = "Got one on Pine St in Shelton too, a 1920s rambler, they want about 410K. " +
  "Also a house split into a triplex over on Alder Street, around 720K";
const TWO_HOUSES = [
  { address: "Pine St, Shelton", sellerAsk: 410000, note: "1920s rambler" },
  { address: "Alder Street", sellerAsk: 720000, note: "triplex, seller would carry the note" },
];
const kept = async (store) => (await store.listContactEvents("LOC", "c1")).filter((e) => e.type === "house_mentioned");

test("an agent who names two more houses by street only is asked for both addresses, and both houses are kept", async () => {
  const { d, uw, store } = await replyTo(TWO_MORE, {
    intent: "new_property", address: "", houses: TWO_HOUSES, sent: PASSED_ICE,
    reply: "Both sound worth a look. What are the addresses on the Pine St one and the Alder St triplex?",
  });
  assert.notEqual(d.qualify?.stage, "closed", "not read as more talk about the first-text house");
  assert.doesNotMatch(d.reply, /keep me in mind/i);
  assert.match(d.reply, /Pine St/);
  assert.match(d.reply, /Alder/);
  assert.equal(uw.length, 0, "no underwrite without a house number");
  const houses = await kept(store);
  assert.deepEqual(houses.map((e) => e.address).sort(), ["Alder Street", "Pine St, Shelton"]);
  const pine = houses.find((e) => /Pine/.test(e.address));
  assert.equal(pine.data.sellerAsk, 410000);
  assert.equal(pine.data.needsAddress, true);
  const pend = (await store.listContactEvents("LOC", "c1")).find((e) => e.type === "address_pending");
  assert.ok(pend, "the address chase starts");
  assert.match(pend.data.hint, /Pine St/);
  assert.match(pend.data.hint, /Alder/);
});

test("the two houses are still kept when the model lists none of them", async () => {
  const { d, store } = await replyTo(TWO_MORE, {
    intent: "deal_available", address: "", sent: PASSED_ICE,
    reply: "Nice, what are the addresses on those two?",
  });
  assert.notEqual(d.qualify?.stage, "closed");
  assert.equal(d.reply, "Nice, what are the addresses on those two?");
  assert.deepEqual((await kept(store)).map((e) => e.address).sort(), ["Alder Street", "Pine St, Shelton"]);
});

test("a reply that forgets to ask where the houses are gets the ask added", async () => {
  const { d } = await replyTo(TWO_MORE, {
    intent: "new_property", address: "", houses: TWO_HOUSES, sent: PASSED_ICE,
    reply: "Appreciate you thinking of me.",
  });
  assert.match(d.reply, /^Appreciate you thinking of me\./);
  assert.match(d.reply, /address/i);
  assert.match(d.reply, /Pine St/);
  assert.match(d.reply, /Alder St/);
});

test("a street with no house number is not underwritten, even when the model calls it the property", async () => {
  const { uw, store } = await replyTo(TWO_MORE, {
    intent: "new_property", address: "Pine St, Shelton", houses: TWO_HOUSES, sent: PASSED_ICE,
    reply: "What are the addresses on the Pine St one and the Alder St triplex?",
  });
  assert.equal(uw.length, 0);
  assert.ok((await store.listContactEvents("LOC", "c1")).some((e) => e.type === "address_pending"));
});

test("when the addresses come back, every house they named is underwritten, not just one", async () => {
  const { uw, store } = await replyTo("Pine is 1412 Pine St Shelton and the triplex is 88 Alder St Shelton", {
    intent: "new_property", address: "1412 Pine St, Shelton, WA", sent: PASSED_ICE,
    houses: [{ address: "1412 Pine St, Shelton, WA", sellerAsk: 0, note: "" }, { address: "88 Alder St, Shelton, WA", sellerAsk: 0, note: "triplex" }],
    reply: "Thanks, running numbers on both today.",
  });
  assert.deepEqual(uw.map((u) => u.address).sort(), ["1412 Pine St, Shelton, WA", "88 Alder St, Shelton, WA"]);
  assert.deepEqual((await kept(store)).map((e) => e.data.needsAddress), [false, false]);
});

test("a house they say is gone is not asked about or kept as a lead", async () => {
  const { d, store } = await replyTo("Sorry, the one on Pine St in Shelton already sold", {
    intent: "rejection", address: "", sent: PASSED_ICE, houses: [{ address: "Pine St, Shelton", sellerAsk: 0, note: "sold" }],
    reply: "No worries, thanks for letting me know.",
  });
  assert.equal(d.reply, "No worries, thanks for letting me know.");
  assert.deepEqual(await kept(store), []);
  assert.ok(!(await store.listContactEvents("LOC", "c1")).some((e) => e.type === "address_pending"));
});

test("talk about the first-text house alone still gets our one question", async () => {
  const { d } = await replyTo("It's on a quiet street, cosmetic fixer", { houses: [] });
  assert.equal(d.qualify.stage, "ask");
});

/* ---------- houses and referrals mentioned in passing (2026-10-14) ---------- */

// 2,014 real threads read: houses named on a call ("I'll have one up in
// Mount Vernon in a few weeks") were never kept, a house named by town with
// no street ("some Stanwood houses") was never asked about, and an agent who
// pointed us at a colleague who "has one coming up" was answered and
// forgotten.
async function callTo(transcript, { houses = [], reply = "Good talking just now.", intent = "question", address = "", sent = PASSED_ICE } = {}) {
  _resetJobs();
  const store = await iceStore(sent);
  const uw = [];
  const { job } = await startReply({
    client: threadClient([["outbound", OPENER]]), locationId: "LOC", saved: QUALIFY_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: transcript, channel: "sms", inboundKind: "call",
    call: { messageId: "m-c", direction: "inbound", at: iso(600000), durationSec: 240, dedupeKey: "call:m-c", transcript },
    deps: {
      draft: async () => ({ ...DRAFT, intent, confidence: "high", needsHuman: false, propertyAddress: address, reply, houses }),
      startUnderwrite: async (args) => { uw.push(args); return { job: { id: "uw-c" } }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  return { d: await store.getReplyDraft(job.draftId), uw, store };
}

test("a house the agent names on a call gets an address ask in the next text", async () => {
  const { d, uw, store } = await callTo("US: anything else on your radar up north?\nTHEM: I've got one in Duvall coming up, needs everything\nUS: love that");
  const houses = await kept(store);
  assert.deepEqual(houses.map((e) => [e.address, e.data.label, e.source, e.data.heard]), [["", "the Duvall one", "call", "them"]]);
  assert.match(d.reply, /address/i);
  assert.match(d.reply, /Duvall/);
  const pend = (await store.listContactEvents("LOC", "c1")).find((e) => e.type === "address_pending");
  assert.ok(pend, "the address chase starts");
  assert.match(pend.data.hint, /Duvall/);
  assert.equal(uw.length, 0);
});

test("a street only we said on a call is not kept as their house", async () => {
  const { d, store } = await callTo("US: is the one on Maple St still around?\nTHEM: not sure, I'll check with the seller", {
    reply: "Thanks, talk soon.", houses: [{ address: "Maple St", sellerAsk: 0, note: "" }],
  });
  assert.deepEqual(await kept(store), []);
  assert.equal(d.reply, "Thanks, talk soon.");
});

test("a call with no speaker labels keeps the house but never starts an underwrite on it", async () => {
  const { uw, store } = await callTo("Speaker 1: so the other one is 77 Birch St in Shelton, it's ready now. Speaker 2: great, send it over", {
    intent: "new_property", address: "48 Cedar Hollow Rd, Shelton, WA 98584",
    houses: [{ address: "77 Birch St, Shelton, WA", sellerAsk: 300000, note: "ready now" }],
  });
  assert.ok(!uw.some((u) => /Birch/.test(u.address || "")), JSON.stringify(uw));
  const houses = await kept(store);
  assert.deepEqual(houses.map((e) => [e.address, e.source, e.data.heard]), [["77 Birch St, Shelton, WA", "call", "unlabelled"]]);
});

test("'some Stanwood houses' gets asked about by town", async () => {
  const { d, uw, store } = await replyTo("I've got some Stanwood houses that need a lot of work", {
    intent: "deal_available", address: "", sent: PASSED_ICE, reply: "Appreciate you thinking of me.",
  });
  assert.match(d.reply, /^Appreciate you thinking of me\./);
  assert.match(d.reply, /addresses on the Stanwood houses/);
  assert.equal(uw.length, 0, "no underwrite without a house number");
  const houses = await kept(store);
  assert.deepEqual(houses.map((e) => [e.address, e.data.label, e.data.town, e.data.needsAddress]), [["", "the Stanwood houses", "Stanwood", true]]);
});

test("an agent who says 'contact Dana at Acme Realty, she has one' raises a referral row and texts nobody", async () => {
  const { d, store } = await replyTo("Nothing right now. Contact Sara Example at John L Scott, she has one coming up: (555) 555-0100", {
    intent: "investor_open", address: "", sent: PASSED_ICE, reply: "Thanks, appreciate the heads up.",
  });
  const refs = (await store.listContactEvents("LOC", "c1")).filter((e) => e.type === "referral_mentioned");
  assert.equal(refs.length, 1);
  assert.deepEqual([refs[0].data.name, refs[0].data.brokerage, refs[0].data.phone], ["Sara Example", "John L Scott", "(555) 555-0100"]);
  assert.equal(d.contactId, "c1");
  const drafts = await store.listReplyDrafts("LOC", { limit: 50 });
  assert.ok(drafts.every((x) => x.contactId === "c1"), "no draft to the person they named");
  assert.doesNotMatch(d.reply, /Sara/);
});

/* ---------- a gate hold earns one redraft (2026-10-08) ---------- */

// Desk rows sat as "needs a person: the draft names $224,000, which is not in
// the offer book" and "the draft says 'cash close'" — words the model could
// have fixed itself if it had been told what was wrong.
const replyWithRedraft = async (drafts, { saved = AUTO_SAVED } = {}) => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  store.listOffers = async () => OFFERS;
  const calls = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved, store, contactId: "c1", message: "still interested?", sendsEnabled: true,
    deps: { draft: async (args) => { calls.push(args); return drafts[Math.min(calls.length, drafts.length) - 1]; }, now: () => NOW, random: () => 0 },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  return { d: await store.getReplyDraft(job.draftId), calls };
};

test("a draft that names a number not in the offer book is redrafted and sent when the redraft is clean", async () => {
  const { d, calls } = await replyWithRedraft([
    { ...DRAFT, reply: "Yes — we can do $430,000 on 12 Elm." },
    { ...DRAFT, reply: "Yes, still interested. Our 410k on 12 Elm stands." },
  ]);
  assert.equal(calls.length, 2, "one redraft, no more");
  assert.equal(calls[0].fix, undefined);
  assert.match(calls[1].fix.join(" · "), /\$430,000, which is not in the offer book/);
  assert.equal(d.reply, "Yes, still interested. Our 410k on 12 Elm stands.");
  assert.equal(d.status, "scheduled", d.autoSend.reason);
  assert.equal(d.autoSendable, true);
  assert.deepEqual(d.flags, []);
  assert.match(d.redraftedFor.join(" · "), /not in the offer book/);
});

test("a redraft that still breaks a gate stays held for Matt", async () => {
  const { d, calls } = await replyWithRedraft([
    { ...DRAFT, reply: "Yes — we can do $430,000 on 12 Elm." },
    { ...DRAFT, reply: "Yes — cash close at $430,000 on 12 Elm." },
  ]);
  assert.equal(calls.length, 2, "one redraft, no more");
  assert.equal(d.status, "draft");
  assert.equal(d.reply, "Yes — we can do $430,000 on 12 Elm.", "the first draft stands");
  assert.match(d.flags.join(" · "), /\$430,000, which is not in the offer book/);
  assert.match(d.autoSend.reason, /^needs a person: /);
  assert.equal(d.redraftedFor, undefined);
  assert.ok(d.redraftHeld?.flags?.length, "the row says the redraft was tried");
});

/* ---------- the float a held reply was waiting for (2026-10-08) ---------- */

// Their text asked us to look at a house; our holding reply ("let me run the
// numbers") was held for Matt; the underwrite it started landed an offer —
// and the float stood down for that very reply. Nothing re-tries it unless the
// timers are on, and even they wait until the held reply is dealt with, so
// the offer sat with no float (proactive: null). The number IS the answer
// that reply promised: the float carries on from it.
const heldPromise = (over = {}) => waitingReply({ inbound: "Take a look at 12 Elm St — needs work.", intent: "new_property",
  reply: "Thanks, let me run the numbers on 12 Elm and come back to you.", propertyAddress: "12 Elm St", gateClean: true, needsHuman: false,
  autoSend: { decided: false, reason: "new property is not on the agent auto-send list" }, createdAt: iso(60_000), ...over });
const floatOver = async (held) => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = withTheirTake(fakeStore([held]));
  store.listOffers = async () => [LANDED];
  const r = await startProactive({ client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", kind: "realm_check", offer: LANDED, deps: { draft: async () => REALM_REPLY } });
  await settle();
  return { r, held: await store.getReplyDraft(held.id) };
};

test("an offer the held reply was waiting on still gets floated", async () => {
  const { r, held } = await floatOver(heldPromise());
  assert.ok(r.job, r.skipped);
  assert.equal(r.job.status, "done", r.job.error);
  assert.equal(held.status, "superseded", "the float is the answer the holding reply promised");
});

test("a held reply the float doesn't answer still holds the float", async () => {
  for (const over of [
    { createdAt: iso(500) },                       // came in after the offer: a new text, not the one the underwrite answers
    { propertyAddress: "40 Oak Ave" },             // another house
    { gateClean: false },                          // a gate caught it: Matt's to read
    { needsHuman: true },
    { intent: "counter" },                         // a person's call
    { autoSend: { decided: false, reason: "needs a person: the draft names $430,000, which is not in the offer book" } },
  ]) {
    const { r, held } = await floatOver(heldPromise(over));
    assert.equal(r.job, null, JSON.stringify(over));
    assert.equal(r.blocked?.draftId, "r1", JSON.stringify(over));
    assert.equal(held.status, "draft");
  }
});

test("a draft held only because it is a person's call, or that the model sent to a person, costs no second call", async () => {
  // No dash (the voice check) and no partner (the invented-people check): a person's call alone.
  const counter = await replyWithRedraft([{ ...DRAFT, intent: "counter", reply: "Thanks, let me look at it." }]);
  assert.equal(counter.calls.length, 1);
  const human = await replyWithRedraft([{ ...DRAFT, needsHuman: true, humanReason: "they asked about terms", reply: "We can do $430,000." }]);
  assert.equal(human.calls.length, 1);
  assert.equal(human.d.status, "draft");
});

/* ---------- a house we passed on before pricing it reopens on their numbers ---------- */

// Matt, 2026-10-11, on 1425 33rd St SE: the sweep passed on it unpriced (a
// misread "turnkey"); the agent came back with a buy price, a rehab figure and
// a resale range, and the bot said we'd moved on. "Even though we passed, if
// the numbers work out we should proceed."
const sweptStore = (reason) => {
  const store = fakeStore();
  const at = new Date(Date.now() - 16 * 3600000).toISOString();
  store.listOffers = async () => [{ id: "p1", address: "1425 33rd St SE, Auburn, WA 98002", status: "we_passed", cashAmount: null,
    createdAt: new Date(Date.now() - 23 * 3600000).toISOString(), updatedAt: at, statusAt: at,
    retired: { at, by: "held-sweep", reason } }];
  return store;
};
const THEIR_TAKE = "I'd guess around 300 to buy, 75k of work, and it resells in the high 400s.";

test("an agent's numbers on a house the sweep passed on before pricing it run the underwrite again", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = sweptStore('turnkey per the agent ("mostly cosmetic")');
  const uw = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: THEIR_TAKE,
    deps: {
      draft: async () => ({ ...DRAFT, intent: "deal_available", confidence: "high", propertyAddress: "1425 33rd St SE, Auburn, WA 98002",
        reply: "Appreciate the numbers, I'll run it on those today.", agentArv: 490000, agentRehab: 75000, agentTakeNote: "300 buy, 75 rehab, high 400s exit" }),
      startUnderwrite: async (args) => { uw.push(args); return { job: { id: "uw-11" } }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(uw.length, 1, "the house runs again on their numbers");
  assert.equal(uw[0].replaceOfferId, "p1");
});

test("an agent's numbers on a condo we passed on don't reopen it", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = sweptStore("not our kind of house — an apartment (single-family only right now)");
  const uw = [];
  await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: THEIR_TAKE,
    deps: {
      draft: async () => ({ ...DRAFT, intent: "deal_available", confidence: "high", propertyAddress: "1425 33rd St SE, Auburn, WA 98002",
        reply: "Thanks, we've moved on from that one.", agentArv: 490000, agentRehab: 75000 }),
      startUnderwrite: async (args) => { uw.push(args); return { job: { id: "uw-12" } }; },
    },
  });
  await settle();
  assert.equal(uw.length, 0);
});

// Matt, 2026-10-13: four stages; Tier 3 is folded into Tier 2, and Tier 2 is
// the agent nurture the app's check-in runs. A "no" used to add tier-3 and
// enroll TIER 3, which dragged the GHL card back into the stage being removed.
test("once GHL follows the offers, an agent's no adds no tier-3 tag and no TIER 3 workflow", async () => {
  const lower = (actions) => (actions || []).filter((a) => (a.type === "add_tags" && (a.tags || []).some((t) => /^tier-[23]$/i.test(t)))
    || (a.type === "add_to_workflow" && /^\s*tier\s*[23]\s*$/i.test(a.workflowName || "")));
  const run = async (saved) => {
    _resetJobs();
    const { client } = ghlStubFor(["agent"]);
    const store = fakeStore();
    const { job } = await startReply({
      client, locationId: "LOC", saved, store, contactId: "c1", sendsEnabled: true, message: "Not interested, thanks",
      deps: { draft: async () => ({ ...DRAFT, intent: "rejection", confidence: "high", needsHuman: false, propertyAddress: "", reply: "Understood, thanks for letting me know." }) },
    });
    await settle();
    assert.equal(job.status, "done", job.error);
    return lower((await store.getReplyDraft(job.draftId)).actions);
  };
  const before = await run(STARTER_SAVED);
  assert.ok(before.length > 0 && before.every((a) => a.status !== "skipped"), `off: the old tier-3 move still runs ${JSON.stringify(before.map((a) => [a.type, a.status]))}`);
  const after = await run({ ...STARTER_SAVED, ghlStages: { mode: "on" } });
  assert.ok(after.length > 0 && after.every((a) => a.status === "skipped" && /pipeline follows the offers/.test(a.detail || "")), JSON.stringify(after.map((a) => [a.type, a.status])));
});

/* ---------- our own reply passing on the house (2026-10-14) ---------- */

// Matt, 2026-10-14: "the agents are saying it's not a fit and we're still
// keeping it in Tier 1". Dana F.: a check-in named her Welfare Ave
// listing, she said it needed a refresh, the bot wrote "probably not enough
// meat for us" — tagged deal_available, so the tier-1 tag, the TIER 1
// workflow and an underwrite all ran on a house we'd just turned down.
const WELFARE = "5413 Welfare Ave NE, Bainbridge Island, WA 98110";
async function ourReplyIs(reply, { saved = STARTER_SAVED, intent = "deal_available", address = WELFARE, message = "Needs a refresh, new carpet and some updates", events = [] } = {}) {
  _resetJobs();
  const store = fakeStore();
  if (events.length) await store.appendContactEvents("LOC", "c1", events);
  const uw = [];
  const { job } = await startReply({
    client: threadClient([["outbound", "Dana, noticed 5413 Welfare Ave NE has been on the market a bit, is that one a project or pretty move-in ready?"]]),
    locationId: "LOC", saved, store, contactId: "c1", sendsEnabled: true, message,
    deps: {
      draft: async () => ({ ...DRAFT, intent, confidence: "high", needsHuman: false, propertyAddress: address, reply }),
      startUnderwrite: async (args) => { if (!args.logOnly) uw.push(args); return { job: { id: "uw-p" } }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  return { d: await store.getReplyDraft(job.draftId), uw, store };
}

test("a reply that says not enough meat runs no tier-1 rule and starts no underwrite", async () => {
  const { d, uw, store } = await ourReplyIs("Sounds mostly cosmetic, probably not enough meat for us on that one. Got anything more distressed sitting right now, on market or off-market?");
  assert.equal(uw.length, 0, "no underwrite on a house we turned down");
  assert.deepEqual(tierOneActions(d.actions).filter((a) => a.status !== "skipped"), [], "not Tier 1");
  assert.equal(d.intent, "investor_open");
  assert.equal(d.qualify?.stage, "pass", "stamped passed, so a racing underwrite stops (threadPassed)");
  assert.match(d.qualify?.why || "", /our reply passed/);
  assert.ok((d.actions || []).some((a) => a.type === "retire_unsent_offer"), "a number we never sent on it closes");
  const set = (await store.listContactEvents("LOC", "c1")).find((e) => e.type === "subject_property_set");
  assert.ok(!set || set.data?.qualifying === "pass", "the app's own Tier 1 leaves it out");
});

test("a reply that passes on one house and chases another still runs the other", async () => {
  const { d, uw } = await ourReplyIs("Appreciate the rundown, think we'll pass on 184th given the subdivide angle. Keep me posted on that Mount Vernon one though, sounds like a good fit for us.",
    { intent: "new_property", address: "18064 Mariposa Ln, Mount Vernon, WA 98274", message: "Also have one in Mount Vernon, 18064 Mariposa Ln, needs a full gut" });
  assert.equal(uw.length, 1);
  assert.equal(d.intent, "new_property");
});

// Albert C., 3932 S Angeline St (2026-10-16): asked what work it needed, he
// wrote "Did you look at the photos?" and the bot answered with 647K fixed
// up, floated 455K and sent a letter. It was new construction; Matt called
// to apologise. Sent to the photos, we pass and ask for their other houses.
const ANGELINE = "3932 S Angeline St, Seattle, WA 98118";
async function photosReply(message, { ours = "Thanks, I'll run the numbers on it. What's your read on the work it needs and where it sells fixed up?", offers = [] } = {}) {
  _resetJobs();
  const store = fakeStore();
  store.listOffers = async () => offers;
  const uw = [];
  const { job } = await startReply({
    client: threadClient([
      ["outbound", "Albert, is 3932 S Angeline St a bit of a project? Always on the hunt for houses that need some love."],
      ["inbound", "Let me know what you can do with it?"],
      ["outbound", ours],
    ]),
    locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true, message,
    deps: {
      draft: async () => ({ ...DRAFT, intent: "question", confidence: "high", needsHuman: false, propertyAddress: ANGELINE,
        reply: "Ran the numbers, I'm seeing it around 647k fixed up. What's the seller hoping to get for it?" }),
      startUnderwrite: async (args) => { uw.push(args); return { job: { id: "uw-ph" } }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  return { d: await store.getReplyDraft(job.draftId), uw };
}

test("an agent who answers 'did you look at the photos' to our question about the work gets a pass and an ask for their other houses, not our number", async () => {
  const unsent = { id: "o-ang", address: ANGELINE, contactId: "c1", status: "new", cashAmount: 455250, createdAt: iso(3600000) };
  const { d, uw } = await photosReply("Did you look at the photos?", { offers: [unsent] });
  assert.equal(uw.length, 0, "no underwrite on a house they told us is done");
  assert.doesNotMatch(d.reply, /647|run the numbers|seller hoping/i, d.reply);
  assert.match(d.reply, /off-market/i, "still asks for their other houses");
  assert.equal(d.intent, "investor_open");
  assert.equal(d.qualify?.stage, "pass");
  assert.match(d.qualify?.why || "", /photos/);
  assert.ok((d.actions || []).some((a) => a.type === "retire_unsent_offer"), "the number we never sent on it closes");
  assert.deepEqual(tierOneActions(d.actions).filter((a) => a.status !== "skipped"), [], "not Tier 1");
});

test("'look at the photos' on a house we already sent a number on is left to the conversation", async () => {
  const sent = { id: "o-ang", address: ANGELINE, contactId: "c1", status: "sent", cashAmount: 455250, sends: [{ at: iso(3600000) }], createdAt: iso(7200000) };
  const { d } = await photosReply("Did you look at the photos?", { offers: [sent] });
  assert.equal(d.intent, "question");
  assert.match(d.reply, /647k/);
});

test("'look at the photos' to a question that wasn't about the work is not a pass", async () => {
  const { d } = await photosReply("Did you look at the photos?", { ours: "When works to see it, Thursday or Friday?" });
  assert.notEqual(d.qualify?.stage, "pass");
  assert.match(d.reply, /647k/);
});

test("a reply that wants the house is untouched", async () => {
  const { d, uw } = await ourReplyIs("Good to know. What do you think it'd be worth fixed up, and what would you budget for the work?", { message: "Needs a new roof and the kitchen is original" });
  assert.equal(uw.length, 1);
  assert.equal(d.intent, "deal_available");
});

// The check-in's listing is an icebreaker like the first text's: one question
// before any underwrite (Matt, 2026-10-08), whichever of our texts named it.
test("a check-in listing gets our one question, not an underwrite", async () => {
  const { d, uw } = await ourReplyIs("Good to know. I'll run the numbers with underwriting today and get back to you.", {
    saved: QUALIFY_SAVED,
    // Before 2026-10-14 the check-in event held the street alone.
    events: [{ type: "agent_pulse_texted", party: "agent", at: iso(3600000), address: "5413 Welfare Ave NE", source: "conversation", data: { reason: "fresh_listing", listingKey: "lk-1" } }],
  });
  assert.equal(uw.length, 0);
  assert.equal(d.qualify?.stage, "ask");
  assert.match(d.reply, QUALIFY_ASK_RX);
  assert.deepEqual(tierOneActions(d.actions).filter((a) => a.status !== "skipped"), []);
});

// GHL's TIER 1 workflow moved the card on the model's intent; with GHL
// following the offers, the offer the underwrite makes is what moves it.
test("with ghlStages on the bot adds no tier-1 tag or TIER 1 workflow, and still underwrites", async () => {
  const { d, uw } = await ourReplyIs("Got it, sounds like a real fixer. What do you think it's worth fixed up?", {
    saved: { ...STARTER_SAVED, ghlStages: { mode: "on" } }, intent: "new_property", message: "New one: 5413 Welfare Ave NE, roof leaks and the foundation is cracked",
  });
  assert.equal(uw.length, 1, "the underwrite still runs");
  const t1 = tierOneActions(d.actions);
  assert.ok(t1.length > 0 && t1.every((a) => a.status === "skipped" && /pipeline follows the offers/.test(a.detail || "")), JSON.stringify(t1.map((a) => [a.type, a.status])));
});

/* ---------- cadence and brush-offs (2026-10-14) ---------- */

const eventsOf = async (store, types) => store.listContactEvents("LOC", "c1", { types });

test("a Redfin auto-reply isn't a text waiting on Matt: no draft, no clock, and the other number is yours", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  let drafted = 0;
  const r = await startReply({
    client, locationId: "LOC", saved: STARTER_NOW, store, contactId: "c1",
    message: "You've reached Redfin, but we actually use a different number for texting - (206) 555-0100. We'll send you a message from that number!",
    deps: { draft: async () => { drafted++; return DRAFT; } },
  });
  await settle();
  assert.equal(r.job, null);
  assert.equal(r.autoReply, true);
  assert.equal(drafted, 0, "nothing for the model to answer");
  assert.equal((await store.listReplyDrafts("LOC", { contactId: "c1" })).length, 0, "nothing waiting in the outbox");
  assert.equal((await eventsOf(store, ["text_summary", "checkin_requested"])).length, 0, "not their reply, and no check-in clock");
  assert.equal((await eventsOf(store, ["reply_not_needed"]))[0]?.data.intent, "auto_reply");
  assert.equal((await eventsOf(store, ["texts_elsewhere"]))[0]?.data.otherNumber, "(206) 555-0100");
});

test("an agent who says check in every two or three months has it on the record, and no two-morning clock", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "Nothing right now. You are on my list. Would you check in no more than every 2-3 months. I get too many of these.",
    deps: { draft: async () => ({ ...DRAFT, intent: "question", needsHuman: true, humanReason: "they asked us to back off", reply: "Will do.", propertyAddress: "" }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const profile = await store.getContactProfile("LOC", "c1");
  assert.equal(profile.facts.checkinEvery.at(-1).value, "75");
  assert.equal((await eventsOf(store, ["checkin_requested"])).length, 0, "no 'their text is waiting' check-in two mornings on");
});

test("'feel free to check back in a couple months' books the check-in two months out, not a weekly chain", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1",
    message: "It's pretty dialed in already. Feel free to check back in a couple months, I'll keep you in mind for any fixers 👍",
    deps: { draft: async () => ({ ...DRAFT, intent: "small_talk", reply: "Will do, talk then.", propertyAddress: "" }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const reqs = await eventsOf(store, ["checkin_requested"]);
  assert.equal(reqs.length, 1, JSON.stringify(reqs.map((e) => e.data)));
  assert.equal(reqs[0].data.kind, "date");
  assert.equal(reqs[0].data.phrase, "a couple months");
  const days = (Date.parse(reqs[0].data.dueAt) - Date.now()) / 86400000;
  assert.ok(days > 59 && days < 61.5, `due in ${days} days`);
  assert.equal((await store.getContactProfile("LOC", "c1")).facts.checkinEvery.at(-1).value, "60");
});

test("'I can't give the address until it lists' starts no address chase", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1",
    message: "I have one coming up in Kent but I cannot give the address until it lists.",
    deps: { draft: async () => ({ ...DRAFT, intent: "new_property", propertyAddress: "", reply: "Fair enough, send it when it's live." }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal((await eventsOf(store, ["address_pending"])).length, 0);
});

/* ---------- an email they text reaches GHL, and buyers who want deals by email (2026-10-15) ---------- */

// Until 2026-10-15 an address texted to us was used once, for the send it came
// with, and GHL's email field never heard of it. And several buyers asked
// for deals by email while every deal went to their phones.
function emailStub({ tags = ["agent"], email = "", dupId = null } = {}) {
  const puts = [];
  const tagCalls = [];
  const client = {
    call: async (path, opts = {}) => {
      if (/^\/contacts\/c1$/.test(path) && !opts.method) return { contact: { id: "c1", firstName: "Sam", lastName: "Buyer", tags, email, phone: "+12065550111" } };
      if (/^\/contacts\/c1$/.test(path) && opts.method === "PUT") { puts.push(opts.body); return { contact: {} }; }
      if (path.startsWith("/contacts/search/duplicate")) {
        if (dupId) return { contact: { id: dupId } };
        const e = new Error("no match"); e.status = 404; throw e;
      }
      if (path.endsWith("/customFields") && !opts.method) return { customFields: [] };
      if (path.endsWith("/notes")) return {};
      if (path.endsWith("/tags")) { tagCalls.push([opts.method || "POST", opts.body.tags]); return {}; }
      if (path.startsWith("/conversations/search")) return { conversations: [] };
      if (path === "/conversations/messages") return { messageId: "m9" };
      if (path.includes("/workflow/")) return { succeeded: true };
      throw new Error(`unexpected ${path}`);
    },
  };
  return { client, puts, tags: tagCalls, emailPuts: () => puts.filter((b) => "email" in b) };
}
const emailEventsOf = (store, type) => (store.events.get("LOC|c1") || []).filter((e) => e.type === type);

test("an email address an agent texts lands on their GHL contact when it has none", async () => {
  _resetJobs();
  const stub = emailStub();
  const store = fakeStore();
  const { job } = await startReply({ client: stub.client, locationId: "LOC", saved: SAVED, store, contactId: "c1",
    message: "Sure, my email is Sam@Example.com", deps: { draft: async () => DRAFT } });
  await settle();
  assert.notEqual(job.status, "error", job.error);
  assert.deepEqual(stub.emailPuts(), [{ email: "sam@example.com" }]);
  assert.equal(emailEventsOf(store, "email_saved")[0].data.email, "sam@example.com");
  assert.equal(store.profiles.get("LOC|c1").email, "sam@example.com");
});

test("an agent's transaction coordinator's address never becomes the agent's email", async () => {
  _resetJobs();
  const stub = emailStub();
  const store = fakeStore();
  await startReply({ client: stub.client, locationId: "LOC", saved: SAVED, store, contactId: "c1",
    message: "Please send it to my TC at jane@example.com", deps: { draft: async () => DRAFT } });
  await settle();
  assert.deepEqual(stub.emailPuts(), []);
  assert.deepEqual(emailEventsOf(store, "email_saved"), []);
  assert.deepEqual(emailEventsOf(store, "email_offered"), [], "someone else's address isn't a question for Matt either");
});

test("a different address with no word on whose it is waits on Today instead of replacing the one on file", async () => {
  _resetJobs();
  const stub = emailStub({ email: "old@example.com" });
  const store = fakeStore();
  await startReply({ client: stub.client, locationId: "LOC", saved: SAVED, store, contactId: "c1",
    message: "send it to new@example.com", deps: { draft: async () => DRAFT } });
  await settle();
  assert.deepEqual(stub.emailPuts(), []);
  const [offered] = emailEventsOf(store, "email_offered");
  assert.deepEqual({ email: offered.data.email, current: offered.data.current }, { email: "new@example.com", current: "old@example.com" });
});

test("an address another GHL contact already has is not saved over this one", async () => {
  _resetJobs();
  const stub = emailStub({ dupId: "someone-else" });
  const store = fakeStore();
  await startReply({ client: stub.client, locationId: "LOC", saved: SAVED, store, contactId: "c1",
    message: "my email is sam@example.com", deps: { draft: async () => DRAFT } });
  await settle();
  assert.deepEqual(stub.emailPuts(), []);
  assert.match(emailEventsOf(store, "email_offered")[0].data.why, /another GHL contact/);
});

test("a buyer who asks for deals by email is switched to email and gets the deal they're on as an email", async () => {
  _resetJobs();
  const stub = emailStub({ tags: ["investor", "dispo-1510-maple-lane"], email: "sam@example.com" });
  const store = fakeStore();
  store.listDeals = async () => [MAPLE];
  const emailed = [];
  const { job } = await startReply({
    client: stub.client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "Can you email me the details instead?",
    deps: {
      linkDealInterest: async (x) => ({ ok: true, linked: true, status: x.status }),
      emailDealTo: async (x) => { emailed.push(x); return { ok: true, status: "draft", draftId: "dx", address: MAPLE.address }; },
      draft: async () => ({ ...INVESTOR_DRAFT, intent: "question", propertyAddress: "", reply: "Sure, I'll get it over to you by email." }),
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.deepEqual(store.profiles.get("LOC|c1").facts.deals_by.map((f) => f.value), ["email"]);
  assert.ok(stub.tags.some(([m, t]) => m === "POST" && t.includes("dispo-deals-by-email")), "the GHL tag mirrors it");
  assert.deepEqual(emailed, [{ contactId: "c1", offerId: "mh" }]);
  assert.ok((await store.getReplyDraft(job.draftId)).warnings.some((w) => /is in the outbox to them by email/.test(w)));
});

test("a buyer who wants deals by email with no address on file is asked for one, and nothing is drafted to nowhere", async () => {
  _resetJobs();
  const stub = emailStub({ tags: ["investor", "dispo-1510-maple-lane"], email: "" });
  const store = fakeStore();
  store.listDeals = async () => [MAPLE];
  const emailed = [];
  const { job } = await startReply({
    client: stub.client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "I prefer email for deals",
    deps: {
      linkDealInterest: async (x) => ({ ok: true, linked: true, status: x.status }),
      emailDealTo: async (x) => { emailed.push(x); return { ok: true, status: "draft" }; },
      draft: async () => ({ ...INVESTOR_DRAFT, intent: "question", propertyAddress: "", reply: "Sure, what's the best email?" }),
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.deepEqual(emailed, []);
  assert.ok((await store.getReplyDraft(job.draftId)).warnings.some((w) => /no address for them/.test(w)));
});

/* ---------- a yes after we passed (2026-10-15) ---------- */

// The funnel review's worst thread: the seller took our 261k on an offer
// marked we_passed four hours earlier, and 11 minutes later the bot answered
// "We've actually moved on from this one for now". The agent asked us to stop
// texting. A yes to our number is never a reason for the machine to
// say goodbye: the reply waits for Matt, and Today says why.
const PASSED_AT = new Date(Date.now() - 4 * 3600000).toISOString();
const WALKED_OFFER = {
  ...NEGOTIATION_OFFER, cashAmount: 261000, status: "we_passed", statusAt: PASSED_AT,
  statusHistory: [{ status: "new", ts: iso(3 * 86400000) }, { status: "sent", ts: iso(2 * 86400000) }, { status: "we_passed", ts: PASSED_AT }],
  sends: [{ ts: iso(2 * 86400000), results: { sms: { ok: true } } }],
};
const YES_SAVED = {
  ...SAVED,
  conversationAi: { enabled: true, autoSend: { debounceSec: 0 }, parties: { agent: {
    autoSend: { enabled: true, intents: ["question", "status_check", "small_talk", "rejection"] } } } },
};
const yesRun = async (draft) => {
  _resetJobs();
  const { client, notes } = ghlStubFor(["agent"]);
  const store = negotiationStore({ ...WALKED_OFFER });
  const { job } = await startReply({
    client, locationId: "LOC", saved: YES_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "Good news, the seller is willing to accept your 261k, cash as-is",
    deps: { draft: async () => ({ ...DRAFT, confidence: "high", propertyAddress: "12 Elm St", ...draft }) },
  });
  await settle();
  return { job, d: await store.getReplyDraft(job.draftId), notes };
};

test("a seller who accepts our number never hears we've moved on", async () => {
  for (const intent of ["question", "acceptance", "small_talk"]) {
    const { job, d } = await yesRun({ intent, reply: "We've actually moved on from this one for now. Anything else that needs work?" });
    assert.equal(job.status, "done", job.error);
    assert.notEqual(d.status, "scheduled", `${intent}: a goodbye to a yes never sends itself`);
    assert.notEqual(d.status, "sent", intent);
    assert.equal(d.autoSend?.decided, false, intent);
    assert.equal(d.yesAfterPass?.offerId, "o1", `${intent}: the draft says they said yes after we passed`);
    assert.equal(d.yesAfterPass?.amount, 261000);
    assert.match(d.humanReason || "", /said yes .*after we passed/i, intent);
  }
});

test("their next text after a yes we passed on is still waiting on that yes, so the bot's answer waits too", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = negotiationStore({ ...WALKED_OFFER });
  // Their yes from an hour ago is on file; nobody has answered it.
  await store.createReplyDraft({ locationId: "LOC", contactId: "c1", status: "draft", party: "agent", intent: "question", propertyAddress: "12 Elm St",
    inbound: "Good news, the seller is willing to accept your 261k, cash as-is", reply: "", flags: [] });
  const { job } = await startReply({
    client, locationId: "LOC", saved: YES_SAVED, store, contactId: "c1", sendsEnabled: true, message: "Did you get my text?",
    deps: { draft: async () => ({ ...DRAFT, intent: "question", confidence: "high", propertyAddress: "", reply: "No worries, if anything off-market crosses your desk let me know." }) },
  });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.notEqual(d.status, "scheduled");
  assert.equal(d.yesAfterPass?.offerId, "o1");
});

test("a reply that walks away from a house they said yes on is held at the send, not sent", async () => {
  const { client } = ghlStub();
  const store = fakeStore([
    { id: "d0", locationId: "LOC", contactId: "c1", status: "superseded", party: "agent", intent: "question", propertyAddress: "12 Elm St",
      inbound: "Good news, the seller is willing to accept your 261k, cash as-is", createdAt: iso(3600000), flags: [] },
    { id: "d1", locationId: "LOC", contactId: "c1", status: "scheduled", channel: "sms", party: "agent", intent: "question", propertyAddress: "12 Elm St",
      inbound: "Hello?", reply: "We've actually moved on from this one for now. Anything else that needs work?", createdAt: iso(60000), flags: [],
      autoSend: { decided: true, reason: "" } },
  ]);
  store.listOffers = async () => [WALKED_OFFER];
  const r = await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true, auto: true });
  assert.match(r.skipped || "", /said yes to our number/);
  const d = await store.getReplyDraft("d1");
  assert.equal(d.status, "draft", "a reply waits for you; it is never binned");
  assert.equal(d.autoSend.decided, false);
});

test("a check-in counting down when they text about a live house is binned at the send", async () => {
  const { client } = ghlStub();
  const store = fakeStore([
    { id: "d0", locationId: "LOC", contactId: "c1", status: "sent", party: "agent", intent: "status_check", propertyAddress: "12 Elm St",
      inbound: "Seller is thinking it over, should know tomorrow", createdAt: iso(2 * 3600000), flags: [] },
    { id: "d1", locationId: "LOC", contactId: "c1", status: "scheduled", channel: "sms", party: "agent", intent: "agent_pulse", inbound: "",
      reply: "Anything new on your desk that needs work?", outbound: { kind: "agent_pulse" }, createdAt: iso(3 * 3600000), flags: [] },
  ]);
  store.listOffers = async () => [{ ...NEGOTIATION_OFFER }];
  const r = await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true, auto: true });
  assert.match(r.skipped || "", /stays out of a live thread/);
  assert.equal((await store.getReplyDraft("d1")).status, "dismissed");
});

test("a nudge the machine would start inside 48 hours of their text about a live house is never drafted", async () => {
  _resetJobs();
  const store = fakeStore([{ id: "d0", locationId: "LOC", contactId: "c1", status: "sent", party: "agent", intent: "question", propertyAddress: "12 Elm St",
    inbound: "Let me talk to the seller tonight", createdAt: iso(5 * 3600000), flags: [] }]);
  store.listOffers = async () => [{ ...NEGOTIATION_OFFER }];
  let drafted = false;
  const r = await startProactive({
    client: deadClient, locationId: "LOC", saved: CHECKINS_ON, store, contactId: "c1", kind: "checkin_due", offer: null,
    subject: { address: "12 Elm St" }, sendsEnabled: true, deps: { draft: async () => { drafted = true; return DRAFT; } },
  });
  assert.equal(r.job, null);
  assert.match(r.skipped || "", /texted 5h ago .* stays out of a live thread/);
  assert.equal(drafted, false);
});

/* ---------- the call ask on their first answer (2026-10-15) ---------- */

// The funnel review: all 8 contracts from outreach agents came after a phone
// call, and agents who talked brought houses 54% of the time against 8%. An
// agent's first answer to our first text closes with one question: other
// fixers, and a quick call this week (no times — no calendar).
import { CALL_ASK_RX, FIXERS_ASK_RX } from "./shared/flip-read.js";
const callOn = (saved) => ({ ...saved, conversationAi: { ...saved.conversationAi, parties: { ...saved.conversationAi.parties,
  agent: { ...saved.conversationAi.parties.agent, callAsk: { enabled: true } } } } });
const questions = (t) => (String(t).match(/\?/g) || []).length;

// Retired (Matt, 2026-11-10): a saved switch from before can't bring it back.
test("a saved call-ask switch can't bring the call ask back on a first answer", async () => {
  const { d, uw } = await replyTo("This one's turnkey, the sellers redid it before listing.", { saved: callOn(QUALIFY_SAVED), intent: "deal_available", lines: [],
    reply: "Makes sense, that one's not for us then. Anything else sitting that needs work?" });
  assert.equal(uw.length, 0);
  assert.doesNotMatch(d.reply, CALL_ASK_RX);
  assert.equal(d.callAskAdded, undefined);
  assert.equal(questions(d.reply), 1, d.reply);
  assert.doesNotMatch(d.reply, /what time works|5-minute/i);
});

// The first text no longer asks for other fixers (2026-10-15), so with the
// call ask off their first answer still asks for the next house, and only that.
test("with the call ask off, a first answer that forgot to ask for other fixers gets that ask and no call", async () => {
  const { d } = await replyTo("This one's turnkey, the sellers redid it before listing.", { intent: "deal_available", lines: [],
    reply: "Makes sense, that one's not for us then." });
  assert.match(d.reply, FIXERS_ASK_RX);
  assert.doesNotMatch(d.reply, CALL_ASK_RX);
  assert.ok(questions(d.reply) <= 1, d.reply);
  // Our second answer to them doesn't repeat it.
  const second = await replyTo("Thanks, will keep you posted", { intent: "small_talk",
    lines: [["inbound", "it's a nice one"], ["outbound", "Got it, thanks."]], reply: "Sounds good, thanks." });
  assert.doesNotMatch(second.d.reply, FIXERS_ASK_RX);
});

// 2026-11-09 (the voice audit): our first reply asked for "other fixers"
// in a third of first answers right after our first text had asked it.
test("an agent our first text already asked for other fixers isn't asked again in our first reply", async () => {
  _resetJobs();
  const store = await iceStore();
  await store.appendContactEvents("LOC", "c1", [{ type: "fixers_asked", party: "agent", at: iso(2 * 86400000), source: "conversation" }]);
  const opener = "Hi Sam, saw your listing on Cedar Hollow Rd. Is it a bit of a project? And if you've got other fixers on your radar, can I see them?";
  const { job } = await startReply({ client: threadClient([["outbound", opener]]), locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "It's turnkey, the sellers redid it.",
    deps: { draft: async () => ({ ...DRAFT, intent: "deal_available", confidence: "high", needsHuman: false, propertyAddress: ICE, reply: "Makes sense, that one's not for us then." }) } });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.reply, "Makes sense, that one's not for us then.");
  assert.equal(d.fixersAskAdded, undefined);
  // The same first answer to a first text that didn't ask still gets the ask.
  const { d: plain } = await replyTo("It's turnkey, the sellers redid it.", { saved: STARTER_SAVED, lines: [], reply: "Makes sense, that one's not for us then." });
  assert.match(plain.reply, FIXERS_ASK_RX);
});

test("the fixers line is never stapled after a reply that already asks a question", async () => {
  const { d } = await replyTo("It's turnkey, the sellers redid it.", { saved: STARTER_SAVED, lines: [], reply: "Makes sense. What's the seller hoping to get?" });
  assert.equal(d.reply, "Makes sense. What's the seller hoping to get?");
  assert.equal(questions(d.reply), 1);
  // Left alone in the first place, not stapled and then written again by
  // the voice check's redraft (which would hide a regression here).
  assert.equal(d.redraftedFor, undefined, JSON.stringify(d.redraftedFor));
  const { withFixersAsk } = await import("./shared/flip-read.js");
  assert.equal(withFixersAsk("Makes sense. What's the seller hoping to get?", 0), "Makes sense. What's the seller hoping to get?");
});

test("the qualify question on a first answer never carries a call ask, whatever was saved", async () => {
  const { d, uw } = await replyTo("Cosmetic fixer", { saved: callOn(QUALIFY_SAVED), lines: [] });
  assert.equal(uw.length, 0);
  assert.equal(d.qualify.stage, "ask");
  assert.match(d.reply, QUALIFY_ASK_RX);
  assert.doesNotMatch(d.reply, CALL_ASK_RX);
  assert.equal(d.autoSendable, true, JSON.stringify(d.flags));
});

test("no call ask after we've already answered them, once we've asked, or when they bring us a house of their own", async () => {
  // We answered their first reply already: this is the second.
  const second = await replyTo("Thanks, will keep you posted", { saved: callOn(STARTER_SAVED), intent: "small_talk",
    lines: [["inbound", "it's a nice one"], ["outbound", "Got it, thanks."]], reply: "Sounds good, thanks." });
  assert.doesNotMatch(second.d.reply, CALL_ASK_RX);
  // Asked before.
  _resetJobs();
  const asked = await iceStore();
  await asked.appendContactEvents("LOC", "c1", [{ type: "call_asked", at: iso(3600000), source: "conversation" }]);
  const { job } = await startReply({ client: threadClient([]), locationId: "LOC", saved: callOn(STARTER_SAVED), store: asked, contactId: "c1", message: "it's turnkey",
    deps: { draft: async () => ({ ...DRAFT, intent: "investor_open", confidence: "high", needsHuman: false, propertyAddress: ICE, reply: "Got it. Anything else sitting?" }) } });
  await settle();
  assert.doesNotMatch((await asked.getReplyDraft(job.draftId)).reply, CALL_ASK_RX);
  // Their own house is the lead (AGENT_BROUGHT): no call ask on top of the address talk.
  const theirs = await replyTo("Got another one, 77 Birch Ln Everett, needs some work", { saved: callOn(STARTER_SAVED), intent: "new_property", address: "77 Birch Ln, Everett, WA 98201", lines: [],
    reply: "Love it. What do you think it's worth fixed up, and what does it need?" });
  assert.doesNotMatch(theirs.d.reply, CALL_ASK_RX);
});

test("a sent call ask is recorded once, and so is the ask for other fixers", async () => {
  const store = fakeStore([{ id: "d1", locationId: "LOC", contactId: "c1", status: "draft", channel: "sms", party: "agent", intent: "investor_open",
    inbound: "it's turnkey", reply: "Makes sense. If you've got other fixers on your radar, I'd love a quick 5-minute call this week, what time works?", createdAt: iso(60000), flags: [] }]);
  const { client } = ghlStubFor(["agent"]);
  await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true });
  const evs = await store.listContactEvents("LOC", "c1");
  assert.deepEqual(evs.filter((e) => ["call_asked", "fixers_asked"].includes(e.type)).map((e) => e.type).sort(), ["call_asked", "fixers_asked"]);
});

/* ---------- a voicemail they left (2026-10-15) ---------- */

test("an agent who left a voicemail about a live house gets a call back first: the text after it waits for you", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = negotiationStore({ ...NEGOTIATION_OFFER });
  const saved = { ...SAVED, conversationAi: { enabled: true, autoSend: { debounceSec: 0 }, parties: { agent: { autoSend: { enabled: true, intents: ["question", "call_followup"] } } } } };
  const transcript = "Hi Matt, it's Dana, calling about the house on Elm, the seller has some news, give me a call back when you can";
  const { job } = await startReply({
    client, locationId: "LOC", saved, store, contactId: "c1", message: transcript, sendsEnabled: true, inboundKind: "call",
    call: { messageId: "m8", direction: "inbound", at: new Date().toISOString(), durationSec: 0, dedupeKey: "call:m8", transcript, missed: true },
    deps: { draft: async () => ({ ...DRAFT, intent: "question", confidence: "high", propertyAddress: "12 Elm St", reply: "Got your message, what's the news?" }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.notEqual(d.status, "scheduled");
  assert.match(d.autoSend.reason, /left a voicemail — call them back/);
  const summary = (await store.listContactEvents("LOC", "c1")).find((e) => e.type === "call_summary");
  assert.equal(summary.data.missed, true, "the summary says nobody talked");
});

/* ---------- 2026-10-15: a write-up ask only at a number Matt approved ---------- */

import { writeUpOkFor, asksWriteUp } from "./reply-agent.js";

test("a reply asking them to write it up at a number Matt hasn't approved waits for him", () => {
  const ask = "Great, glad that works. If the seller's good at 410k, could you write it up on NWMLS forms for us to sign?";
  const g = gate({ intent: "realm_yes", reply: ask }, { writeUpOk: false });
  assert.ok(g.flags.some((f) => /write it up .* at a number you haven't approved — approve it on the offer first/.test(f)), g.flags.join(" · "));
  assert.ok(!gate({ intent: "realm_yes", reply: ask }, { writeUpOk: true }).flags.some((f) => /haven't approved/.test(f)), "approved: as before");
  // Wanting them on our side in general is not a write-up ask.
  assert.equal(asksWriteUp("If anything else comes up, we'd love to have you represent us on the buy side."), false);
  assert.equal(asksWriteUp("Could you represent us on the offer?"), true);
  // They handed the write-up back to us: saying we're not agents is required, not held.
  const back = gate({ intent: "question", reply: "We're not agents and don't have one on this, so we can't put it on NWMLS forms ourselves. Who on your side would write it up?" },
    { writeUpOk: false, inboundMessage: "Write up whatever you like and send it over" });
  assert.ok(!back.flags.some((f) => /haven't approved/.test(f)), back.flags.join(" · "));
});

test("the write-up gate reads the house's number from the book", () => {
  const numbers = [{ address: "12 Elm St, Renton, WA 98056", amount: 410000, approved: false }, { address: "9 Oak St, Kent, WA", amount: 300000, approved: true }];
  assert.equal(writeUpOkFor(numbers, "12 Elm St"), false);
  assert.equal(writeUpOkFor(numbers, "9 Oak St"), true);
  assert.equal(writeUpOkFor(numbers, "1 Nowhere Rd"), true, "no number on that house: not this gate");
  assert.equal(writeUpOkFor(numbers, ""), true, "no house named, and one is approved");
  assert.equal(writeUpOkFor([numbers[0]], ""), false, "no house named, and none approved");
  assert.equal(writeUpOkFor([], "12 Elm St"), true);
});

/* ---------- 2026-10-15: agents work for us ---------- */

// 2026-12-10 replay: "when it fits" had the bot pitch the buyer side to agents
// who hadn't asked. Representing us is the write-up step (AGENT_REPRESENT_RULE).
test("the agent rules keep asking them to represent us for the write-up step, and a passing wish is not a write-up ask", async () => {
  const { AGENT_GOAL_RULE } = await import("./shared/conversation-ai.js");
  assert.match(AGENT_GOAL_RULE, /REPRESENTING US IS THE WRITE-UP STEP/);
  assert.doesNotMatch(AGENT_GOAL_RULE, /AGENTS WORK FOR US: when it fits/);
  assert.equal(asksWriteUp("Thanks! If anything rough comes up, we'd love to have you represent us on the purchase, so you'd earn the buyer side too."), false,
    "the write-up gate still reads only a write-up ask");
});

/* ---------- a house the agent brings us gets the screen too (qualifyFirst.brought) ---------- */

// Matt, 2026-10-16: of 132 houses agents raised, 51 they had already called
// cosmetic or turnkey, and the machine's number on those died. Their own
// house is still the lead: unclear after our question, it goes to Matt.
const BROUGHT = "4417 Somerset Ln, Everett, WA 98203";
const BROUGHT_SAVED = { ...STARTER_SAVED, conversationAi: { ...STARTER_SAVED.conversationAi,
  parties: { ...STARTER_SAVED.conversationAi.parties, agent: { ...STARTER_SAVED.conversationAi.parties.agent, qualifyFirst: { enabled: true, brought: true } } } } };

test("a house the agent brings that they call cosmetic gets the pass and the ask for others, not an underwrite", async () => {
  const { d, uw } = await replyTo("I have another one, 4417 Somerset Ln in Everett. Just needs paint and carpet, pretty dated.", { saved: BROUGHT_SAVED, address: BROUGHT });
  assert.equal(uw.length, 0);
  assert.equal(d.qualify?.stage, "pass");
  assert.equal(d.qualify?.address, BROUGHT);
  assert.match(d.reply, /on or off-market|listed or off-market/);
  assert.deepEqual(tierOneActions(d.actions).map((a) => a.type), [], "not Tier 1");
});

test("a house the agent brings with real trouble in their words runs at once", async () => {
  const { d, uw } = await replyTo("Got one for you, 4417 Somerset Ln Everett. Estate sale, needs a new roof and the foundation is settling.", { saved: BROUGHT_SAVED, address: BROUGHT });
  assert.equal(uw.length, 1);
  assert.equal(d.qualify?.stage, "qualified");
});

test("a house the agent brings with nothing said about it gets our one question first", async () => {
  const { d, uw } = await replyTo("Have this one for you, 4417 Somerset Ln Everett", { saved: BROUGHT_SAVED, address: BROUGHT });
  assert.equal(uw.length, 0, "the answer decides");
  assert.equal(d.qualify?.stage, "ask");
  assert.match(d.reply, QUALIFY_ASK_RX);
});

// 2026-11-09 review: our one question went in the same words to every house
// an agent brought (one wording per agent), so the second house's question
// repeated the first, the voice check held it, and the model was asked to
// rewrite our question. The next wording along goes instead.
test("a second house an agent brings gets our question in new words, and it still sends itself", async () => {
  const { openerVariant } = await import("./shared/outreach-opener.js");
  const { QUALIFY_ASKS } = await import("./shared/flip-read.js");
  const earlier = QUALIFY_ASKS[openerVariant("c1", 3) % QUALIFY_ASKS.length];
  const OTHER = "77 Birch Ln, Everett, WA 98201";
  const { d } = await replyTo("Have this one for you too, 4417 Somerset Ln Everett", {
    saved: BROUGHT_SAVED, address: BROUGHT,
    lines: [["outbound", OPENER], ["inbound", "Not that one, but I have 77 Birch Ln in Everett"], ["outbound", earlier], ["inbound", "I'll find out"]],
    sent: [{ id: "s-ask", locationId: "LOC", contactId: "c1", status: "sent", channel: "sms", intent: "deal_available", reply: earlier, sentText: earlier,
      qualify: { stage: "ask", address: OTHER }, createdAt: iso(3600000 * 3), sentAt: iso(3600000 * 3) }],
  });
  assert.equal(d.qualify?.stage, "ask");
  assert.match(d.reply, QUALIFY_ASK_RX);
  assert.notEqual(d.reply, earlier, "not the question we already sent them");
  assert.equal(d.redraftedFor, undefined, JSON.stringify(d.redraftedFor));
  assert.equal(d.autoSendable, true, JSON.stringify(d.flags));
});

test("an off-market cosmetic house the agent brings with the seller's number is still run (7034 S K St)", async () => {
  _resetJobs();
  const store = await iceStore();
  const uw = [];
  const { job } = await startReply({
    client: threadClient([["outbound", OPENER]]), locationId: "LOC", saved: BROUGHT_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "4417 Somerset Ln. $250,000. Off market. Cosmetic fixer",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "deal_available", confidence: "high", needsHuman: false, propertyAddress: BROUGHT,
        propertyDetails: { sellerAsk: 250000 }, reply: "Thanks, I'll take a look." }),
      startUnderwrite: async (args) => { uw.push(args); return { job: { id: "uw-q" } }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.qualify?.stage, "qualified");
  assert.equal(uw.length, 1);
});

test("with the brought screen off, a house the agent brings underwrites at once as before", async () => {
  const { d, uw } = await replyTo("I have another one, 4417 Somerset Ln in Everett. Just needs paint and carpet.", { address: BROUGHT });
  assert.equal(uw.length, 1);
  assert.equal(d.qualify, undefined);
});

import { agentTakeFromText } from "./reply-agent.js";
test("work already done is not the agent's rehab number (217 N French Ave: 56k done before it was listed)", () => {
  assert.equal(agentTakeFromText("It had 56k in work done before it was listed.  Still needs updating.  It was built in 1967."), null);
  assert.equal(agentTakeFromText("they put 40k into repairs last year"), null);
  assert.equal(agentTakeFromText("needs about 60k of work")?.rehab, 60000, "work to do still reads");
});

test("the first-text house with 56k of work already done gets our question even when the model reads 56k as their rehab", async () => {
  const { qualifyRehab } = await import("./reply-agent.js");
  const said = "It had 56k in work done before it was listed.  Still needs updating.  It was built in 1967.";
  assert.equal(qualifyRehab({ rehab: 56000 }, said), 0);
  assert.equal(qualifyRehab({ rehab: 60000 }, "needs about 60k of work"), 60000);
  assert.equal(qualifyRehab({ rehab: 60000 }, "roof and kitchen, call it 60"), 60000, "the model's read stands when nothing says it's done");
  _resetJobs();
  const store = await iceStore();
  const uw = [];
  const { job } = await startReply({
    client: threadClient([["outbound", OPENER]]), locationId: "LOC", saved: QUALIFY_SAVED, store, contactId: "c1", sendsEnabled: true, message: said,
    deps: {
      draft: async () => ({ ...DRAFT, intent: "deal_available", confidence: "high", needsHuman: false, propertyAddress: ICE,
        agentTake: { arv: 0, rehab: 56000 }, reply: "Good to know." }),
      startUnderwrite: async (args) => { if (!args.logOnly) uw.push(args); return { job: { id: "uw-q" } }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.qualify?.stage, "ask");
  assert.equal(uw.length, 0);
});

/* ---------- a house the conversation raised is Tier 1 (2026-10-16) ---------- */

// Matt, 2026-10-16: "Tier 1 should be allowed even if there is no draft or
// offer. As long as they've offered a valid address or have indicated it's
// an actual flip opportunity." An agent answered our first text with "It
// needs a lot of work"; the bot rightly asked its one question, priced
// nothing, and nothing put the card in Tier 1. The planner reads what the
// reply files (shared/ghl-stages.js raisedHouses).
import { raisedHouses } from "./shared/ghl-stages.js";
const houseRecord = async (store) => (await store.listContactEvents("LOC", "c1")).filter((e) => ["house_mentioned", "property_details", "house_closed", "subject_property_set"].includes(e.type));

test("an agent who says the first-text house needs a lot of work raises it for Tier 1 while the bot asks its one question", async () => {
  const { d, uw, store } = await replyTo("It needs a lot of work.", { extra: { propertyDetails: { condition: "needs a lot of work" } } });
  assert.equal(d.qualify.stage, "ask");
  assert.equal(uw.length, 0, "still no underwrite: the question comes first");
  const raised = raisedHouses({ events: await houseRecord(store) });
  assert.deepEqual(raised.map((h) => [h.address, h.open]), [[ICE, true]]);
});

test("a house the agent brings us with its address is raised for Tier 1", async () => {
  const birch = "77 Birch Ln, Everett, WA 98201";
  const { store } = await replyTo("Got another one, 77 Birch Ln Everett, needs some work", { intent: "new_property", address: birch, houses: [{ address: birch, note: "needs some work" }] });
  const raised = raisedHouses({ events: await houseRecord(store) });
  assert.deepEqual(raised.map((h) => [h.address, h.open]), [[birch, true]]);
});

test("our pass after their answer closes the house they raised, so the card goes back to Tier 2", async () => {
  const sent = [{ id: "q1", locationId: "LOC", contactId: "c1", status: "sent", createdAt: iso(3600000), reply: "…", qualify: { stage: "ask", address: ICE } }];
  const { d, store } = await replyTo("Mostly paint and floors, seller just wants list", {
    sent, lines: [["outbound", OPENER], ["inbound", "It needs a lot of work."], ["outbound", "Good to know. Is it big-ticket stuff like roof, foundation or systems, or more paint and flooring? And what's got the seller selling?"]],
  });
  assert.equal(d.qualify.stage, "pass");
  await store.appendContactEvents("LOC", "c1", [{ type: "property_details", party: "agent", at: iso(3 * 3600000), address: ICE, data: { condition: "needs a lot of work" } }]);
  const events = await houseRecord(store);
  const closed = events.find((e) => e.type === "house_closed");
  assert.equal(closed?.data?.why, "we passed on it");
  assert.deepEqual(raisedHouses({ events }).map((h) => h.open), [false]);
});

// Bend, 2026-10-22 (Jamanna G., Allison K. R., Megan N., Ashley N.): the
// agent's words raised the house, the bot passed on it in its next reply,
// and the model filed that reply as investor_open. Only a deal_available
// reply's pass closed the house, so all four cards sat in Tier 1.
test("the bot's pass closes the house it raised whatever the reply was filed as, so the card goes back to Tier 2", async () => {
  const { store } = await replyTo("More of a remodel to Refresh. Everything else is in working order. Seller situation is good.", {
    intent: "investor_open",
    reply: "Sounds like a refresh more than a true fixer, probably not the right fit for us on this one. Got anything else stale or distressed on your radar, on market or off?",
    lines: [["outbound", OPENER], ["inbound", "It's a fixer."]],
  });
  await store.appendContactEvents("LOC", "c1", [{ type: "property_details", party: "agent", at: iso(3 * 3600000), address: ICE, data: { condition: "fixer, can be completely remodeled" } }]);
  const events = await houseRecord(store);
  assert.equal(events.find((e) => e.type === "house_closed")?.data?.why, "we passed on it");
  assert.deepEqual(raisedHouses({ events }).map((h) => h.open), [false]);
});

test("a reply that asks about the house closes nothing", async () => {
  const { store } = await replyTo("It's a fixer.", { intent: "investor_open", reply: "Good to know. What's the seller's situation?" });
  assert.equal((await houseRecord(store)).filter((e) => e.type === "house_closed").length, 0);
});

// 1128 N Jackson Ave (2026-10-22): Matt quoted 975K by text, the agent said
// "Ok ✅", and with no row of ours on the house the card sat in Tier 2.
test("their yes on a house is filed for Tier 1, even with no row of ours on it", async () => {
  const jackson = "1128 N Jackson Ave, Tacoma, WA 98406";
  const { store } = await replyTo("Ok ✅", { intent: "acceptance", address: jackson, reply: "Great, I'll get the paperwork moving." });
  const agreed = (await store.listContactEvents("LOC", "c1")).filter((e) => e.type === "house_agreed");
  assert.deepEqual(agreed.map((e) => e.address), [jackson]);
  assert.deepEqual(raisedHouses({ events: agreed }).map((h) => [h.address, h.open]), [[jackson, true]]);
});

// 2026-10-30, Lake Tapps: we'd passed on the house they raised on a call;
// the bot asked after the house our first text named, they said it sold
// and was never distressed, and the subject moved back onto it. The 7am
// sweep read that as "they gave us" the house and put the card in Tier 1.
test("the house we texted them about stays ours when the thread comes back to it, so it doesn't put them in Tier 1", async () => {
  const { store } = await replyTo("Sold back in the summer, it wasn't distressed", {
    saved: STARTER_SAVED, intent: "question",
    reply: "Got it, must've had old data on that one. Keep me in mind for anything with real distress.",
    lines: [["outbound", OPENER], ["inbound", "Call me tonight"], ["outbound", "Thanks for the call. What's the exact address on the Cedar Hollow one?"]],
  });
  const events = await houseRecord(store);
  const set = events.find((e) => e.type === "subject_property_set");
  assert.equal(set?.data?.ours, true, JSON.stringify(set));
  assert.deepEqual(raisedHouses({ events }).filter((h) => h.open), []);
});

test("a house they bring us is never marked ours", async () => {
  const birch = "77 Birch Ln, Everett, WA 98201";
  const { store } = await replyTo("Got another one, 77 Birch Ln Everett", { saved: STARTER_SAVED, intent: "new_property", address: birch });
  const set = (await houseRecord(store)).find((e) => e.type === "subject_property_set");
  assert.equal(set?.address, birch);
  assert.equal(set?.data?.ours, undefined);
});

/* ---------- a reply the bot couldn't place goes at once (2026-10-18) ---------- */

// Matt, 2026-10-18, on an agent pitching her own buyer and her son's loan:
// the bot read it as `other`, held it as a person's call, and the daytime
// pass only let it go two to four hours later. "I just want the app to be
// responding in real time." With autoSend.otherNow on, a clean agent `other`
// reply is scheduled like any other; every gate still holds it. (A confident
// `other` already goes as a question; this is the medium read that sat.)
const OTHER_NOW_SAVED = (otherNow) => ({ ...STARTER_SAVED, conversationAi: { ...STARTER_SAVED.conversationAi, autoSend: { ...STARTER_SAVED.conversationAi.autoSend, otherNow } } });
async function otherReply({ otherNow = true, party = "agent", draft = {} } = {}) {
  _resetJobs();
  const { client } = ghlStubFor([party === "investor" ? "investor" : "agent"]);
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: OTHER_NOW_SAVED(otherNow), store, contactId: "c1", sendsEnabled: true,
    message: "I have a husband and wife who want to buy a 3/2 on a little land and fix it up",
    deps: { draft: async () => ({ ...DRAFT, intent: "other", confidence: "medium", needsHuman: false, propertyAddress: "",
      reply: "Ha, I just buy the fixers myself. If you run into a distressed one needing work, can I take a look?", ...draft }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  return store.getReplyDraft(job.draftId);
}

test("an agent's text the bot couldn't place is answered at once when every check is clean", async () => {
  const d = await otherReply();
  assert.equal(d.status, "scheduled", JSON.stringify(d.autoSend));
  assert.match(d.autoSend?.reason || "", /couldn't place/);
});

test("a reply the bot couldn't place still waits when the switch is off, a gate trips, it needs a person, or it's a buyer's", async () => {
  assert.equal((await otherReply({ otherNow: false })).status, "draft", "ships off");
  assert.equal((await otherReply({ draft: { needsHuman: true } })).status, "draft", "the model asked for a person");
  assert.equal((await otherReply({ draft: { confidence: "low" } })).status, "draft", "a gate tripped");
  assert.equal((await otherReply({ draft: { reply: "Send it over, I'd pay $250,000 for it." } })).status, "draft", "a number is never sent by this");
  assert.equal((await otherReply({ party: "investor" })).status, "draft", "never an investor's");
});

// Matt, 2026-10-21: agents told us the work ("Foundation and it needs floors
// door cabinets etc") and the bot came back with "what would the work run?".
// They push back: you're the flipper, do the analysis yourself.
test("a reply that asks the agent what the work would run is caught and written again", async () => {
  const asks = gate({ intent: "deal_available", reply: "Got it. What do you think it's worth fixed up, and roughly what would the work run?" },
    { inboundMessage: "Foundation and it needs floors door cabinets etc" });
  assert.equal(asks.ok, false);
  assert.match(asks.flags.join(";"), /we run our own numbers/);
  const forward = gate({ intent: "deal_available", reply: "Foundation plus the interior, got it. I'll run the numbers. What's the seller hoping to get?" },
    { inboundMessage: "Foundation and it needs floors door cabinets etc" });
  assert.equal(forward.ok, true, forward.flags.join(";"));
  // The investor side is not this rule: buyers ask us, and we ask them their rehab appetite.
  assert.equal(gate({ intent: "question", reply: "What would you budget for the rehab?" }, { party: "investor" }).flags.some((f) => /our own numbers/.test(f)), false);
  const { redraftOnGate } = await import("./reply-agent.js");
  const draft = { ...DRAFT, intent: "deal_available", reply: "Got it. What do you think it's worth fixed up, and roughly what would the work run?" };
  const gateFor = (d) => evaluateReplyGates({ draft: d, allowedAmounts: [410000], inboundMessage: "Foundation and floors" });
  const r = await redraftOnGate({ draft, gate: gateFor(draft), gateFor, redraft: async () => ({ reply: "Got it, I'll run the numbers. What's the seller hoping to get?" }) });
  assert.equal(r.gate.ok, true);
  assert.match(r.draft.reply, /seller hoping/);
});

/* ---------- a float that never left is not "the number I mentioned" (2026-10-21) ---------- */

import { whatWentOut } from "./reply-agent.js";

test("a float that was queued but never sent is not a number we mentioned", () => {
  const queued = { id: "o1", status: "new", sends: [], proactive: { realmCheckAt: "2026-10-14T15:34:46.083Z" } };
  assert.notEqual(whatWentOut(queued), "number", "the stamp goes on when it's queued; a reply superseded it");
  assert.equal(whatWentOut({ ...queued, floatSentAt: "2026-10-14T15:40:00.000Z" }), "number", "once it left, it's the number we floated");
});

/* ---------- skeleton: every house they name is a draft for Matt (2026-10-19) ---------- */

// Matt: "When someone mentions a property can we make a draft for that (just
// agent/address is fine, NO AUTOUNDERWRITE)". With autoUnderwriteMode
// "skeleton" the conversation starts one for every house they name with a
// full address — not only the one the rule would have underwritten — and
// the underwriter makes it a skeleton (auto-underwrite-draft-only.test.mjs).
const SKELETON_SAVED = { ...QUALIFY_SAVED, autoPricing: { enabled: true }, autoUnderwriteMode: "skeleton" };
const ASKED = "Give me a call about 1412 Pine St in Kent and 88 Alder St over there too, both rentals the owner is tired of";
const KENT = [{ address: "1412 Pine St, Kent, WA 98031" }, { address: "88 Alder St, Kent, WA 98031" }];

test("with skeleton on, every house they name is started as a skeleton for you to look at, even on a text the rule doesn't underwrite", async () => {
  const { uw } = await replyTo(ASKED, { saved: SKELETON_SAVED, intent: "wants_call", address: "", houses: KENT,
    lines: [["outbound", OPENER], ["inbound", "Sold already, sorry"], ["outbound", "No worries, anything else that needs work?"]],
    sent: [{ id: "p1", locationId: "LOC", contactId: "c1", status: "sent", createdAt: iso(3600000), reply: "…", qualify: { stage: "pass", address: ICE } }],
    reply: "We do buy in Kent. Let me take a look at both." });
  assert.deepEqual(uw.map((u) => u.address).sort(), ["1412 Pine St, Kent, WA 98031", "88 Alder St, Kent, WA 98031"], "the call is yours; the houses are still skeletons");
  // Without skeleton on, a call ask starts nothing (the rule underwrites a house only on a lead).
  const off = await replyTo(ASKED, { saved: { ...QUALIFY_SAVED, autoPricing: { enabled: true } }, intent: "wants_call", address: "", houses: KENT,
    lines: [["outbound", OPENER], ["inbound", "Sold already, sorry"], ["outbound", "No worries, anything else that needs work?"]],
    sent: [{ id: "p1", locationId: "LOC", contactId: "c1", status: "sent", createdAt: iso(3600000), reply: "…", qualify: { stage: "pass", address: ICE } }],
    reply: "We do buy in Kent. Let me take a look at both." });
  assert.equal(off.uw.length, 0);
});

test("with automatic pricing off, every house they name goes on your list to price, and the bot still asks its one question first", async () => {
  // The live account's settings, with no autoPricing key saved.
  const LIVE = { ...QUALIFY_SAVED, autoUnderwriteMode: "engine", pricingV2: { liveA: true, liveB: "live" }, brickedOnDrafts: true, brickedSendsConfident: true };
  const { uw, d } = await replyTo(ASKED.replace("Give me a call about", "I have"), { saved: LIVE, intent: "investor_open", address: "", houses: KENT,
    lines: [["outbound", OPENER], ["inbound", "Sold already, sorry"], ["outbound", "No worries, anything else that needs work?"]],
    sent: [{ id: "p1", locationId: "LOC", contactId: "c1", status: "sent", createdAt: iso(3600000), reply: "…", qualify: { stage: "pass", address: ICE } }],
    reply: "We do buy in Kent. What would the seller take?" });
  assert.deepEqual(uw.map((u) => u.address).sort(), ["1412 Pine St, Kent, WA 98031", "88 Alder St, Kent, WA 98031"]);
  assert.ok(d.actions.filter((a) => a.type === "start_underwrite").some((a) => /yours to price/.test(a.why || "")), JSON.stringify(d.actions.map((a) => a.why)));
  // Still asking about the first-text house: its row is made for you, and nothing chases it.
  assert.deepEqual((await replyTo("Cosmetic fixer", { saved: LIVE })).logged.map((u) => u.address), [ICE]);
  assert.equal((await replyTo("Cosmetic fixer", { saved: LIVE })).uw.length, 0);
});

test("a house named in a question, in lower case, beside one we have, or while the bot passed was never written down", async () => {
  const LIVE = { ...QUALIFY_SAVED, autoUnderwriteMode: "engine" };
  const lines = [["outbound", OPENER], ["inbound", "Sold already, sorry"], ["outbound", "No worries, anything else that needs work?"]];
  const sent = [{ id: "p1", locationId: "LOC", contactId: "c1", status: "sent", createdAt: iso(3600000), reply: "…", qualify: { stage: "pass", address: ICE } }];
  const go = async (words, over = {}) => (await replyTo(words, { saved: LIVE, intent: "question", address: "", houses: [], lines, sent, reply: "Let me look.", ...over })).logged.map((u) => u.address);
  assert.deepEqual(await go("What would you pay for 612, 628 and 1019 S Alder St?"),
    ["612 S Alder St", "628 S Alder St", "1019 S Alder St"]);
  assert.deepEqual(await go("have you seen 1412 pine st in kent"), ["1412 Pine St, Kent"]);
  assert.deepEqual(await go("1412 Pine St is turnkey, not a project", { intent: "deal_available", address: "1412 Pine St, Kent, WA 98031" }), ["1412 Pine St, Kent, WA 98031"]);
  assert.deepEqual(await go("The one at 1412 Pine St sold for 525"), [], "a sale isn't a house to price");
  assert.deepEqual(await go("stop texting me about 1412 Pine St", { intent: "opt_out" }), []);
  assert.deepEqual(await go("This one is pretty turnkey", { intent: "deal_available", address: "1412 Pine St, Kent, WA 98031" }), [], "turnkey, and not a house they typed");
  const on = await go("What would you pay for 612 and 628 S Alder St?", { saved: { ...LIVE, autoPricing: { enabled: true } } });
  assert.deepEqual(on, [], "with automatic pricing on nothing is logged on the side");
});

test("with skeleton on, the first-text house we're still asking our one question about gets no skeleton", async () => {
  const { uw } = await replyTo("Cosmetic fixer", { saved: SKELETON_SAVED });
  assert.equal(uw.length, 0);
});

test("with skeleton on, houses named on a lead the rule underwrites one of are all started, each once", async () => {
  const { uw } = await replyTo(ASKED.replace("Give me a call about", "I have"), { saved: SKELETON_SAVED, intent: "investor_open", address: "", houses: KENT,
    lines: [["outbound", OPENER], ["inbound", "Sold already, sorry"], ["outbound", "No worries, anything else that needs work?"]],
    sent: [{ id: "p1", locationId: "LOC", contactId: "c1", status: "sent", createdAt: iso(3600000), reply: "…", qualify: { stage: "pass", address: ICE } }],
    reply: "We do buy in Kent. Let me take a look at both." });
  assert.deepEqual(uw.map((u) => u.address).sort(), ["1412 Pine St, Kent, WA 98031", "88 Alder St, Kent, WA 98031"]);
});

// Matt (2026-11-04): Bricked's credits are few — "can we use our auto underwrite instead?" Engine
// mode prices every house they name on our own comps and photo scope, the same houses skeleton
// mode would have drafted (engine-mode.test.mjs has the run itself).
test("with our own underwrite on, every house they name is priced, the same houses a skeleton would have been", async () => {
  const ENGINE_SAVED = { ...QUALIFY_SAVED, autoPricing: { enabled: true }, autoUnderwriteMode: "engine" };
  const opts = { intent: "wants_call", address: "", houses: KENT,
    lines: [["outbound", OPENER], ["inbound", "Sold already, sorry"], ["outbound", "No worries, anything else that needs work?"]],
    sent: [{ id: "p1", locationId: "LOC", contactId: "c1", status: "sent", createdAt: iso(3600000), reply: "…", qualify: { stage: "pass", address: ICE } }],
    reply: "We do buy in Kent. Let me take a look at both." };
  const { uw } = await replyTo(ASKED, { ...opts, saved: ENGINE_SAVED });
  assert.deepEqual(uw.map((u) => u.address).sort(), ["1412 Pine St, Kent, WA 98031", "88 Alder St, Kent, WA 98031"]);
  const lead = await replyTo(ASKED.replace("Give me a call about", "I have"), { ...opts, intent: "investor_open", saved: ENGINE_SAVED });
  assert.deepEqual(lead.uw.map((u) => u.address).sort(), ["1412 Pine St, Kent, WA 98031", "88 Alder St, Kent, WA 98031"], "each once");
  const icebreaker = await replyTo("Cosmetic fixer", { saved: ENGINE_SAVED });
  assert.equal(icebreaker.uw.length, 0, "the first-text house we're still asking about isn't priced yet");
});

/* ---------- a flyer they send is a house (2026-10-22) ---------- */
// Matt: "Are we able to scrub images that people sent over and create the
// drafts from the address(es) that are in the image?" An agent answered "send
// over the addresses" with two flyers and no words; the bot sent the canned
// photo line and Matt typed both drafts by hand.

const FLYERS = ["7413 Soundview Dr, Edmonds, WA 98026", "13645 3rd Ave S, Burien, WA 98168"];
const withPhotos = (saved, on) => ({ ...saved, conversationAi: { ...saved.conversationAi, media: { ...(saved.conversationAi.media || {}), readAddresses: on } } });
async function photoReply({ on = true, intent = "media" } = {}) {
  _resetJobs();
  const store = await iceStore();
  const uw = [];
  const seen = { read: 0, message: null };
  const { job } = await startReply({
    client: threadClient([["outbound", OPENER], ["inbound", "I have a couple"], ["outbound", "Nice, send over the addresses and I'll start running numbers on them."]]),
    locationId: "LOC", saved: withPhotos(SKELETON_SAVED, on), store, contactId: "c1", sendsEnabled: true, message: "", attachments: 4,
    deps: {
      photoUrls: async () => ["https://x.site/1.jpg", "https://x.site/2.jpg"],
      readPhotos: async () => { seen.read++; return FLYERS; },
      draft: async ({ message }) => { seen.message = message; return { ...DRAFT, intent, confidence: "high", needsHuman: false, propertyAddress: "", reply: "Got them, thanks. I'll run both." }; },
      startUnderwrite: async (args) => { uw.push(args); return { job: { id: "uw-q" } }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  return { uw, seen, d: await store.getReplyDraft(job.draftId) };
}

test("an agent who sends flyers with no words gets a draft for each address printed on them", async () => {
  const { uw, seen } = await photoReply();
  assert.equal(seen.read, 1);
  assert.match(seen.message, /\[photo → 7413 Soundview Dr, Edmonds, WA 98026\]/, "the model reads the address, not the picture");
  assert.deepEqual(uw.map((u) => u.address).sort(), [...FLYERS].sort());
});

test("with reading photos off, a bare photo gets the canned line and nothing is read", async () => {
  const { uw, seen, d } = await photoReply({ on: false });
  assert.equal(seen.read, 0);
  assert.equal(seen.message, null, "no model call on a bare photo");
  assert.equal(uw.length, 0);
  assert.equal(d.intent, "media");
});

test("a flyer placed in an email's body is read too, and makes its draft", async () => {
  _resetJobs();
  const store = await iceStore();
  const uw = [];
  let urls = null;
  const { job } = await startReply({
    client: threadClient([["outbound", OPENER]]), locationId: "LOC", saved: withPhotos(SKELETON_SAVED, true), store, contactId: "c1", sendsEnabled: true,
    channel: "email", message: `<p>Here's one that just came up</p><img src="https://x.site/flyer.png">`,
    deps: {
      photoUrls: async () => [],
      readPhotos: async (us) => { urls = us; return [FLYERS[0]]; },
      draft: async () => ({ ...DRAFT, intent: "new_property", confidence: "high", needsHuman: false, propertyAddress: FLYERS[0], reply: "Thanks, I'll take a look." }),
      startUnderwrite: async (args) => { uw.push(args); return { job: { id: "uw-q" } }; },
    },
  });
  for (let i = 0; i < 100 && job.status !== "done" && job.status !== "error"; i++) await settle();
  assert.equal(job.status, "done", job.error);
  assert.deepEqual(urls, ["https://x.site/flyer.png"]);
  assert.deepEqual(uw.map((u) => u.address), [FLYERS[0]]);
});

/* ---------- short sales and bank-owned houses (2026-10-29) ---------- */

// Matt, 2026-10-29: "in our current buy box, we don't buy short sales or
// bank-owned properties. If anyone, like an agent, mentions that it's a
// short sale or bank-owned, then just say, 'Hey yeah, we don't like to touch
// those. We're going to pass on it.'" Until then "short sale" and
// "bank-owned" read as distress — a reason to run the numbers.
const BANK_HOUSE = "4521 S Holly St, Seattle, WA 98118";
async function bankSaleReply(message, { intent = "deal_available", offers = [], reply = "Thanks! Let me run the numbers on it and I'll text you where we'd be." } = {}) {
  _resetJobs();
  const store = fakeStore();
  store.listOffers = async () => offers;
  const uw = [];
  const { job } = await startReply({
    client: threadClient([["outbound", "Hi, is 4521 S Holly St a bit of a project? Always on the hunt for houses that need some love."]]),
    locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true, message,
    deps: {
      draft: async () => ({ ...DRAFT, intent, confidence: "high", needsHuman: false, propertyAddress: BANK_HOUSE, reply }),
      startUnderwrite: async (args) => { if (!args.logOnly) uw.push(args); return { job: { id: "uw-bank" } }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  return { d: await store.getReplyDraft(job.draftId), uw };
}

test("an agent who says the house is a short sale gets Matt's pass, not an underwrite", async () => {
  const { d, uw } = await bankSaleReply("Yes it needs a full gut. FYI it's a short sale, so any offer needs bank approval");
  assert.equal(uw.length, 0, "no credits on a house we won't buy");
  assert.equal(d.reply, "Hey, yeah, we don't like to touch those. We're going to pass on it.");
  assert.equal(d.intent, "investor_open");
  assert.equal(d.qualify?.stage, "pass", "stamped passed, so a racing underwrite stops");
  assert.match(d.qualify?.why || "", /short sale/);
  assert.deepEqual(tierOneActions(d.actions).filter((a) => a.status !== "skipped"), [], "not Tier 1");
  assert.ok((d.actions || []).some((a) => a.type === "retire_unsent_offer"), "a number we never sent on it closes");
  assert.ok(["sent", "scheduled"].includes(d.status), `the pass goes out by itself (${d.status})`);
});

test("an agent who says the house is bank-owned gets the same pass, even with a showing on offer", async () => {
  const { d, uw } = await bankSaleReply("It's bank owned, REO. Happy to show it tomorrow if you want to take a look", { intent: "wants_walkthrough" });
  assert.equal(uw.length, 0);
  assert.equal(d.reply, "Hey, yeah, we don't like to touch those. We're going to pass on it.");
  assert.match(d.qualify?.why || "", /bank-owned/);
  assert.ok(["sent", "scheduled"].includes(d.status), `the pass goes out by itself (${d.status})`);
});

test("'it's not a short sale' is a house like any other", async () => {
  const { d, uw } = await bankSaleReply("Needs a new roof and the kitchen is original. It's not a short sale, seller has equity");
  assert.notEqual(d.reply, "Hey, yeah, we don't like to touch those. We're going to pass on it.");
  assert.notEqual(d.qualify?.stage, "pass");
  assert.equal(uw.length, 1);
});

test("a short sale named on a house we already sent a number on drafts the pass and waits for Matt", async () => {
  const sent = { id: "o-holly", address: BANK_HOUSE, contactId: "c1", status: "sent", cashAmount: 312000, sends: [{ at: iso(86400000), results: { sms: { ok: true } } }], createdAt: iso(2 * 86400000) };
  const { d, uw } = await bankSaleReply("Seller says thanks. Just so you know it's a short sale, the bank will have to approve", { intent: "status_check", offers: [sent] });
  assert.equal(uw.length, 0);
  assert.equal(d.reply, "Hey, yeah, we don't like to touch those. We're going to pass on it.");
  assert.notEqual(d.status, "sent", "walking from a number we sent is Matt's call");
  assert.match(d.humanReason || "", /short sale/);
});

/* ---------- the walk-away, end to end on the dial's Full settings (Matt, 2026-11-04) ---------- */
// The rule tests above call the guard alone. These run a whole reply the way prod is set: the dial
// on Full (counter band, hold-then-pass and the follow-up clock all on), grade A live, walk-away on.

import { applyAutonomy } from "./shared/autonomy.js";

const WALK_OFFER = {
  id: "w1", locationId: "LOC", contactId: "c1", address: "12 Elm St, Seattle, WA 98101", status: "sent",
  arv: 600000, repairs: 80000, cashAmount: 300000, createdAt: new Date().toISOString(),
  autoUnderwrite: { basis: "engine" }, pricing: { live: true, grade: "A", open: 300000, walkAway: 315000, moves: 0 },
};
const walkSaved = () => {
  const s = applyAutonomy(STARTER_SAVED, "full");
  return { ...s, conversationAi: { ...s.conversationAi, autoSend: { ...s.conversationAi.autoSend, debounceSec: 0 } }, pricingV2: { liveA: true, walkaway: true } };
};
const walkRun = async ({ offer = WALK_OFFER, message, draft }) => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = negotiationStore(offer);
  const order = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: walkSaved(), store, contactId: "c1", sendsEnabled: true, message,
    deps: {
      draft: async () => ({ ...DRAFT, confidence: "high", needsHuman: false, propertyAddress: "12 Elm St", reply: "Let me look at that.", ...draft }),
      reviseOfferToCounter: async ({ amount }) => { order.push(["revise", amount]); return { ok: true, address: "12 Elm St", amount }; },
      sendOfferDocs: async ({ afterCounter }) => { order.push(["send", afterCounter]); return { ok: true, address: "12 Elm St", channels: ["sms"] }; },
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  return { d: await store.getReplyDraft(job.draftId), order };
};

test("on the Full dial, their number under a grade-A walk-away is taken and the paper re-issued at it", async () => {
  const { d, order } = await walkRun({ message: "seller would do 310k on 12 Elm", draft: { intent: "counter", counterAmount: 310000 } });
  assert.deepEqual(order, [["revise", 310000], ["send", true]], `${d.status}: ${d.autoSend?.reason || d.humanReason}`);
  assert.match(d.reply, /310k works for us on 12 Elm St/);
});

test("on the Full dial, their number just over a grade-A walk-away moves us halfway, never past it", async () => {
  const { d, order } = await walkRun({ message: "seller would do 325k on 12 Elm", draft: { intent: "counter", counterAmount: 325000 } });
  assert.deepEqual(order, [["revise", 312500], ["send", true]], `${d.status}: ${d.autoSend?.reason || d.humanReason}`);
  assert.match(d.reply, /We can come up to 312\.5k|We can come up to 312,500/);
});

// Matt, 2026-11-04: "if they push back on us on price, can we proactively offer a higher counter,
// ratcheting up to our own walkaway?" A push with no number of theirs: halfway to the walk-away,
// then the walk-away as the best we can do, then a no closes it the usual way.
test("an agent who says our grade-A number is too low, with no number of their own, gets us halfway to the walk-away and the paper at it", async () => {
  const { d, order } = await walkRun({ message: "That's way too low for the seller on 12 Elm", draft: { intent: "rejection", counterAmount: 0 } });
  assert.deepEqual(order, [["revise", 307500], ["send", true]], `${d.status}: ${d.autoSend?.reason || d.humanReason}`);
  assert.equal(d.reply, "We can come up to 307,500 on 12 Elm St. Sending the updated offer over now.");
  assert.equal(d.intent, "counter", "a push on price, answered — not filed as their no");
  assert.match(d.autoSend?.reason || "", /they pushed back on price with no number; stepping up to \$307,500 toward the \$315,000 walk-away/);
  assert.ok(!(d.actions || []).some((x) => x.type === "requote_from_agent_numbers" || x.type === "mark_offer_passed"), JSON.stringify((d.actions || []).map((x) => x.type)));
  assert.ok(!d.counterHold && !d.callCounter, "we moved: no 'holding at 300k' and no call card left on the row");
});

test("an ask to come up with no number moves us the same way", async () => {
  const { d, order } = await walkRun({ message: "Any chance you can come up on 12 Elm?", draft: { intent: "counter", counterAmount: 0 } });
  assert.deepEqual(order, [["revise", 307500], ["send", true]], `${d.status}: ${d.autoSend?.reason || d.humanReason}`);
  assert.match(d.autoSend?.reason || "", /they pushed back on price/);
});

test("a second push with no number gets the walk-away as the best we can do", async () => {
  const offer = { ...WALK_OFFER, cashAmount: 307500, pricing: { ...WALK_OFFER.pricing, moves: 1 },
    revisions: [{ by: "walkaway", ts: new Date().toISOString(), cashAmount: [300000, 307500] }] };
  const { d, order } = await walkRun({ offer, message: "Still not enough for them", draft: { intent: "rejection", counterAmount: 0 } });
  assert.deepEqual(order, [["revise", 315000], ["send", true]], `${d.status}: ${d.autoSend?.reason || d.humanReason}`);
  assert.equal(d.reply, "Best we can do on 12 Elm St is 315k as-is. Sending the updated offer over now.");
});

test("after the walk-away, a push with no number moves nothing: their no closes it", async () => {
  const offer = { ...WALK_OFFER, cashAmount: 315000, pricing: { ...WALK_OFFER.pricing, moves: 2 },
    revisions: [{ by: "walkaway", ts: new Date().toISOString(), cashAmount: [307500, 315000] }] };
  const { d, order } = await walkRun({ offer, message: "Still too low, sorry", draft: { intent: "rejection", counterAmount: 0 } });
  assert.deepEqual(order, []);
  assert.equal(d.intent, "rejection");
});

test("a no because the house is gone never steps us up", async () => {
  const { d, order } = await walkRun({ message: "Too low, and the seller accepted another offer this morning", draft: { intent: "rejection", counterAmount: 0 } });
  assert.deepEqual(order, []);
  assert.equal(d.intent, "rejection");
});

// OFF-08 (2026-11-09): "can't do that, they're going to rent it out" stepped our number up halfway.
test("a seller who is going to rent it instead doesn't get a higher number", async () => {
  const { d, order } = await walkRun({ message: "They can't do that on 12 Elm, the seller is going to rent it out instead", draft: { intent: "rejection", counterAmount: 0 } });
  assert.deepEqual(order, [], "no step-up, no re-issued letter");
  assert.equal(d.intent, "rejection");
});

test("'it needs more work' isn't a push on price, so it never steps us up", async () => {
  const { d, order } = await walkRun({ message: "Not for us, it needs more work than the photos show", draft: { intent: "rejection", counterAmount: 0 } });
  assert.deepEqual(order, []);
  assert.equal(d.intent, "rejection");
});

test("with the walk-away switch off, too low steps nothing up", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = negotiationStore(WALK_OFFER);
  const order = [];
  const saved = { ...walkSaved(), pricingV2: { liveA: true, walkaway: false } };
  const { job } = await startReply({
    client, locationId: "LOC", saved, store, contactId: "c1", sendsEnabled: true, message: "That's way too low",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "rejection", confidence: "high", needsHuman: false, counterAmount: 0, propertyAddress: "12 Elm St", reply: "Understood. What would the seller need to see?" }),
      reviseOfferToCounter: async ({ amount }) => { order.push(["revise", amount]); return { ok: true }; },
      sendOfferDocs: async ({ afterCounter }) => { order.push(["send", afterCounter]); return { ok: true, channels: ["sms"] }; },
    },
  });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.ok(!order.some(([k]) => k === "revise"), JSON.stringify(order));
  assert.equal(d.intent, "rejection");
});

/* ---------- 2026-12-16: pricing by hand, and an agent names a number before they ever had ours ---------- */
// The walk-away and the counter hold answer their number with ours. On a house
// the engine priced and nobody sent, checked or said, "310k works for us" and
// "we're going to hold at 300,000" were the first the agent heard of it.

const UNSENT = { ...WALK_OFFER, status: "new", sends: [], statusHistory: [] };

test("the bot took an agent's number on a house whose price nobody had checked or sent, because it was under the app's own walk-away", async () => {
  const { d, order } = await walkRun({ offer: UNSENT, message: "seller would do 310k on 12 Elm", draft: { intent: "counter", counterAmount: 310000 } });
  assert.deepEqual(order, [], "no new price and no letter");
  assert.ok(!["scheduled", "sent"].includes(d.status), `${d.status}: ${d.autoSend?.reason}`);
  assert.doesNotMatch(d.reply, /works for us/);
  assert.match(d.autoSend?.reason || "", /waiting for you to approve the number/);
});

test("the bot came up on a price the agent had never been given", async () => {
  for (const draft of [{ intent: "rejection", counterAmount: 0 }, { intent: "counter", counterAmount: 0 }]) {
    const { d, order } = await walkRun({ offer: UNSENT, message: "That's way too low for the seller on 12 Elm, can you come up?", draft });
    assert.deepEqual(order, [], draft.intent);
    assert.doesNotMatch(d.reply, /come up to/, d.reply);
  }
});

test("a number the agent has still steps up to the walk-away, however they got it", async () => {
  const texted = await walkRun({ message: "seller would do 310k on 12 Elm", draft: { intent: "counter", counterAmount: 310000 } });
  assert.deepEqual(texted.order, [["revise", 310000], ["send", true]]);
  const approved = await walkRun({ offer: { ...UNSENT, approved: { amount: 300000, at: new Date().toISOString(), by: "needs_matt" } },
    message: "seller would do 310k on 12 Elm", draft: { intent: "counter", counterAmount: 310000 } });
  assert.deepEqual(approved.order, [["revise", 310000], ["send", true]], "you approved the number");
});

test("the bot said it was holding at a price the agent had never been given", async () => {
  const unsent = { ...HELD_OFFER, status: "new", sends: [], autoUnderwrite: { basis: "engine" }, pricing: { live: true, grade: "B", open: 300000, walkAway: 315000, moves: 0 } };
  const { d, marks } = await holdRun({ offer: unsent, message: "Seller says 335 and not a dollar less",
    draft: { intent: "counter", counterAmount: 335000, reply: "Let me run that by my partner and get back to you." } });
  assert.equal(marks.length, 0, "no hold, so no check-in says the number later");
  assert.ok(!["scheduled", "sent"].includes(d.status), `${d.status}: ${d.autoSend?.reason}`);
  assert.doesNotMatch(d.reply, /300,000/, d.reply);
  assert.deepEqual(d.unsentCounter, { offerId: "o1", theirs: 335000, ours: 300000 }, "it is a price for you to settle");
  // Closed on our side, and they never had the number either.
  const closed = await holdRun({ offer: { ...unsent, status: "we_passed", statusAt: new Date().toISOString() }, message: "Seller says 335 on 12 Elm",
    draft: { intent: "counter", counterAmount: 335000, reply: "Let me look." } });
  assert.doesNotMatch(closed.d.reply, /300,000/, closed.d.reply);
  assert.ok(!["scheduled", "sent"].includes(closed.d.status), `${closed.d.status}: ${closed.d.autoSend?.reason}`);
});

test("a hold on a price they never had was rewritten without the number and still left by itself, and the check-ins named it later", async () => {
  const unsent = { ...HELD_OFFER, status: "new", sends: [], autoUnderwrite: { basis: "engine" }, pricing: { live: true, grade: "B", open: 300000, walkAway: 315000, moves: 0 } };
  const again = await holdRun({ offer: unsent, message: "Seller says 335 and not a dollar less",
    draft: (args) => ({ intent: "counter", counterAmount: 335000, reply: args?.fix ? "That's a fair bit above where we'd be. Any room on their side?" : "Let me look." }) });
  assert.equal(again.marks.length, 0);
  assert.ok(!["scheduled", "sent"].includes(again.d.status), `${again.d.status}: ${again.d.autoSend?.reason}`);
});

test("a number you approved, or one the agent has, is still held at by itself", async () => {
  const unsent = { ...HELD_OFFER, status: "new", sends: [], autoUnderwrite: { basis: "engine" }, pricing: { live: true, grade: "B", open: 300000, walkAway: 315000, moves: 0 } };
  for (const over of [{ approved: { amount: 300000, at: new Date().toISOString(), by: "needs_matt" } }, { floatSentAt: new Date(Date.now() - 86400000).toISOString() }]) {
    const { d, marks } = await holdRun({ offer: { ...unsent, ...over }, message: "Seller says 335 and not a dollar less",
      draft: { intent: "counter", counterAmount: 335000, reply: "Let me look." } });
    assert.match(d.reply, /hold at 300,000/, JSON.stringify(Object.keys(over)));
    assert.equal(d.status, "scheduled", d.autoSend?.reason);
    assert.equal(marks.length, 1);
  }
});

/* ---------- 2026-11-09: the bot's numbers never top the seller's or drift from ours ---------- */

// Rough numbers the money gate never saw: the bot's own "likely 450ish",
// "our number is 400", "the mid 400s" on a 380K offer went past it.
const roughGate = (reply, over = {}) => evaluateReplyGates({ draft: { ...DRAFT, intent: "question", reply, propertyAddress: "12 Elm St" },
  party: "agent", allowedAmounts: [380000], ourAmount: 380000, inboundMessage: "what can you do on it?", ...over });

test("our number is 400 on a 380k offer is held", () => {
  const g = roughGate("Honestly our number is 400 on it.");
  assert.equal(g.ok, false);
  assert.ok(g.flags.some((f) => /\$400,000, above our \$380,000 offer/.test(f)), g.flags.join(" | "));
});

test("likely 450ish is held", () => {
  const g = roughGate("We're likely 450ish on it.");
  assert.equal(g.ok, false);
  assert.ok(g.flags.some((f) => /\$450,000/.test(f)), g.flags.join(" | "));
});

test("mid 400s on a 380k offer is held", () => {
  const g = roughGate("Probably somewhere in the mid 400s for us.");
  assert.equal(g.ok, false);
  assert.ok(g.flags.some((f) => /\$433,000, above our \$380,000 offer/.test(f)), g.flags.join(" | "));
});

test("the seller's bottom is 450 said back to the agent is not read as ours, and goes", () => {
  const g = roughGate("Got it, so the seller's bottom is 450. We're at 380k on it as-is.", { inboundMessage: "seller's bottom is 450" });
  assert.equal(g.ok, true, g.flags.join(" | "));
});

// A float that named no house, then a re-run row above it: the reply bot
// quoted the new row as if nothing had gone out.
const FIR_ADDR = "7 Fir Loop, Puyallup, WA 98371";
test("a re-run that came in above the number we floated isn't texted by the reply bot", async () => {
  _resetJobs();
  const client = withMessages(ghlStubFor(["agent"]).client, [
    { direction: "outbound", dateAdded: hoursAgo(50), body: "Ran the numbers. We'd probably come in near 515ish as-is, quick close. In the realm for the seller?" },
    { direction: "inbound", dateAdded: hoursAgo(1), body: "Any update on your number?" },
  ]);
  const rerun = { id: "fr2", locationId: "LOC", contactId: "c1", address: FIR_ADDR, cashAmount: 548000, status: "new", createdAt: hoursAgo(20),
    autoUnderwrite: { passed: true, compsUsedCount: 4 } };
  const store = negotiationStore(rerun);
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: "Any update on your number?", sendsEnabled: true,
    deps: { draft: async () => ({ ...DRAFT, intent: "question", reply: "Ran it again, we can do 548k on 7 Fir Loop.", propertyAddress: "7 Fir Loop" }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.notEqual(d.status, "scheduled");
  assert.ok(d.flags.some((f) => /\$548,000, above the 515K we last texted on 7 Fir Loop/.test(f)), d.flags.join(" | "));
});

// 2026-11-06: the agent named the seller's number, and two minutes later the
// bot floated ours 49K over it. The agent said yes.
test("an agent who says the seller would take anything over 850 never hears 899 from us", async () => {
  const RIDGE = { id: "rg", locationId: "LOC", contactId: "c1", address: "23 Ridge Ct, Redmond, OR 97756", cashAmount: 899000, askingPrice: 975000, status: "new",
    createdAt: hoursAgo(3), autoUnderwrite: { passed: true, basis: "engine", grade: "A" }, pricing: { live: true, grade: "A", open: 899000, walkAway: 899000, moves: 0 } };
  const run = async ({ events = [], details = null }) => {
    _resetJobs();
    const { client } = ghlStubFor(["agent"]);
    const store = negotiationStore(RIDGE);
    if (events.length) store.events.set("LOC|c1", events);
    const { job } = await startReply({
      client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: "Seller told me anything north of 850 gets a signature", sendsEnabled: true,
      deps: { draft: async () => ({ ...DRAFT, intent: "question", propertyAddress: "23 Ridge Ct", ...(details ? { propertyDetails: details } : {}),
        reply: "Makes sense. We'd probably come in near 899k as-is, quick close. Does that work for them?" }) },
    });
    await settle();
    assert.equal(job.status, "done", job.error);
    return store.getReplyDraft(job.draftId);
  };
  // The number in this very message (the model's read of it).
  const now = await run({ details: { sellerAsk: 850000 } });
  assert.notEqual(now.status, "scheduled");
  assert.ok(now.flags.includes("the seller's number on 23 Ridge Ct is 850K: we never offer above it"), now.flags.join(" | "));
  // The number already on their record.
  const before = await run({ events: [{ type: "property_details", party: "agent", at: hoursAgo(1), address: "23 Ridge Ct", data: { sellerAsk: 850000 } }] });
  assert.ok(before.flags.includes("the seller's number on 23 Ridge Ct is 850K: we never offer above it"), before.flags.join(" | "));
  // Saying their number back, or ours at it, goes.
  const { quotesFor } = await import("./reply-agent.js");
  const q = quotesFor([{ address: RIDGE.address, amount: 899000, sellerNumber: 850000 }], "23 Ridge Ct");
  assert.equal(evaluateReplyGates({ draft: { ...DRAFT, reply: "850 works on our end.", propertyAddress: "23 Ridge Ct" }, party: "agent",
    allowedAmounts: [899000, 850000], ourAmount: 899000, inboundMessage: "", quotes: q }).flags.some((f) => /seller's number/.test(f)), false);
});

// Two agents on one house (2026-11-07): Matt priced it for one agent; the
// machine floated a higher number to the second.
test("a second agent on the same house isn't floated a different number than the one Matt gave the first", async () => {
  const QUARRY = "310 Quarry Ave, Bremerton, WA 98312";
  const ours = { id: "pk2", address: QUARRY, contactId: "c1", cashAmount: 305500, status: "new", createdAt: hoursAgo(2), autoUnderwrite: { passed: true, compsUsedCount: 4 } };
  const matts = { id: "pk1", address: QUARRY, contactId: "c-first", cashAmount: 290000, status: "sent", createdAt: hoursAgo(72), sends: [{ ts: hoursAgo(71) }] };
  const float = async (offer, extra = {}) => {
    _resetJobs();
    const client = withMessages(ghlStubFor(["agent"]).client, []);
    const store = withTheirTake(fakeStore());
    store.listOffers = async () => [offer, matts];
    let drafted = false;
    const r = await startProactive({ client, locationId: "LOC", saved: PRICING_ON, store, contactId: "c1", kind: "realm_check", offer, sendsEnabled: true, ...extra,
      deps: { draft: async () => { drafted = true; return { ...DRAFT, intent: "realm_check", reply: `We'd likely land around ${Math.round(offer.cashAmount / 1000)}k on 310 Quarry Ave.` }; } } });
    await settle();
    return { r, drafted };
  };
  const held = await float(ours);
  assert.equal(held.r.job, null);
  assert.match(held.r.skipped, /you gave another agent 290K on 310 Quarry Ave and this number is 306K — one number per house/);
  assert.equal(held.drafted, false);
  const same = await float({ ...ours, cashAmount: 290000 });
  assert.ok(same.r.job, same.r.skipped);
  const pressed = await float(ours, { personAsked: true });
  assert.ok(pressed.r.job, "a person pressing Float has decided");
});

// Engine mode (2026-11-07): three of the first five floats came off rows the
// old machine priced before it, on rehab well under the age floor.
test("an unsent pre-engine row with rehab under the age floor isn't floated", async () => {
  const OLD = { id: "pe1", address: "342 Wren St, Kent, WA 98030", contactId: "c1", cashAmount: 186250, arv: 340000, repairs: 6000, status: "new",
    createdAt: hoursAgo(30), autoUnderwrite: { passed: true, compsUsedCount: 4 } };
  const float = async (saved) => {
    _resetJobs();
    const client = withMessages(ghlStubFor(["agent"]).client, []);
    const store = withTheirTake(fakeStore());
    store.listOffers = async () => [OLD];
    const priced = [];
    store.getHousePricing = async () => null;
    store.upsertHousePricing = async (_l, key, doc) => { priced.push({ key, doc }); return doc; };
    let drafted = false;
    const r = await startProactive({ client, locationId: "LOC", saved, store, contactId: "c1", kind: "realm_check", offer: OLD, sendsEnabled: true,
      deps: { draft: async () => { drafted = true; return { ...DRAFT, intent: "realm_check", reply: "We'd likely land around 186k on 342 Wren St." }; } } });
    await settle();
    return { r, drafted, priced };
  };
  const engine = await float({ ...PRICING_ON, autoUnderwriteMode: "engine" });
  assert.equal(engine.r.job, null);
  assert.match(engine.r.skipped, /342 Wren St: a number the old machine priced before engine mode, never sent — it's being re-priced; nothing floats on it/);
  assert.equal(engine.drafted, false);
  assert.equal(engine.priced.length, 1, "the touch re-prices the house in the engine");
  const legacy = await float(PRICING_ON);
  assert.ok(legacy.r.job, legacy.r.skipped);
});

// Hold, then pass, after Matt texted a higher number himself (2026-11-05):
// the hold said the book's number, under his.
test("the counter hold never says a number below the one Matt texted on that house", async () => {
  _resetJobs();
  const typedAt = new Date(Date.now() - 2 * 86400000);
  const client = withMessages(ghlStubFor(["agent"]).client, [
    { direction: "outbound", dateAdded: typedAt.toISOString(), body: "Ran it past my partner and we could stretch to about 320,000 if that closes it out." },
  ]);
  const offer = { ...HELD_OFFER, createdAt: new Date(Date.now() - 6 * 86400000).toISOString() };
  const store = negotiationStore(offer);
  store.events.set("LOC|c1", [{ type: "hand_reply", at: new Date(typedAt.getTime() + 20000).toISOString(), data: { via: "ghl", chars: 80 } }]);
  const { job } = await startReply({
    client, locationId: "LOC", saved: HOLD_SAVED(true), store, contactId: "c1", message: "Seller says 345", sendsEnabled: true,
    deps: { draft: async () => ({ ...DRAFT, confidence: "high", propertyAddress: "12 Elm St", intent: "counter", counterAmount: 345000, reply: "Let me run that by my partner." }),
      markCounterHold: async () => ({ ok: true }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.doesNotMatch(d.reply, /hold at 300,000/);
  assert.notEqual(d.status, "scheduled");
  assert.match(d.humanReason || "", /you texted 320K on 12 Elm St; the offer says 300,000/);
});

// The engine priced the house on its rehab; the agent then put the work far
// higher. Floating our number on top of their read is a person's call.
test("an engine number the agent put more work on after we priced it isn't floated by the machine", async () => {
  const ENGINE = { ...LANDED, id: "e9", pricing: { live: true, grade: "A", open: 410000, walkAway: 425000, rehab: 40000, moves: 0 },
    autoUnderwrite: { passed: true, basis: "engine", grade: "A" } };
  const float = async (extra = {}) => {
    _resetJobs();
    const { client } = ghlStubFor(["agent"]);
    const store = withTheirTake(fakeStore());
    store.listOffers = async () => [ENGINE];
    let drafted = false;
    const r = await startProactive({ client, locationId: "LOC", saved: PRICING_ON, store, contactId: "c1", kind: "realm_check", offer: ENGINE, sendsEnabled: true, ...extra,
      deps: { draft: async () => { drafted = true; return { ...DRAFT, intent: "realm_check", reply: "Ran 12 Elm. We'd likely land around 410k cash, as-is. Is that in the realm for your seller?" }; } } });
    await settle();
    return { r, drafted };
  };
  const held = await float();
  assert.equal(held.r.job, null);
  assert.match(held.r.skipped, /^12 Elm St: the agent put the work at 85K after we priced it on 40K/);
  assert.equal(held.drafted, false);
  const pressed = await float({ personAsked: true });
  assert.ok(pressed.r.job, "a person pressing Float has decided");
});

// Review, 2026-11-09: hold texts now round down to the thousand. A house we
// already told "still at 300,640" must not hear "still at 300,000" as a
// second goodbye at a lower number.
test("a closed house told our odd number before the rounding doesn't get a second goodbye at the rounded one", async () => {
  _resetJobs();
  const client = withMessages(ghlStubFor(["agent"]).client, [
    { direction: "outbound", dateAdded: hoursAgo(30), body: "Understood. We're still at 300,640 on 12 Elm St; if anything changes on the seller's side, I'm here." },
  ]);
  const offer = { ...HELD_OFFER, cashAmount: 300640, status: "we_passed" };
  const store = negotiationStore(offer);
  const { job } = await startReply({
    client, locationId: "LOC", saved: HOLD_SAVED(), store, contactId: "c1", sendsEnabled: true, message: "Seller still needs 400 to cover the payoff",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "counter", confidence: "high", counterAmount: 400000, propertyAddress: "12 Elm St",
        reply: "Got it, let me check whether there's any room and get back to you." }),
      setOfferStatus: async ({ status }) => ({ ok: true, address: offer.address, status }),
      markCounterHold: async () => ({ ok: true }),
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.doesNotMatch(d.reply, /still at 300,000/, d.reply);
  assert.equal(d.humanReason, "we already told them we're still at 300,640 on 12 Elm St; nothing more to say");
});

// The agent's own figure said with a cue word was never one the bot could
// echo; the rough reader reads our words, not more of theirs.
test("an agent's 'best is 350' is not a number the bot may say back, as before", () => {
  const g = evaluateReplyGates({ draft: { ...DRAFT, intent: "question", reply: "Got it, 350 could work for us.", propertyAddress: "12 Elm St" },
    party: "agent", allowedAmounts: [400000], ourAmount: 400000, inboundMessage: "Best they'd do is 350." });
  assert.equal(g.ok, false);
  assert.ok(g.flags.some((f) => /\$350,000, which is not in the offer book/.test(f)), g.flags.join(" | "));
});

/* ---------- promises and claims the bot can't keep (2026-11-09 audit) ---------- */

// After the 10/22 prompt fix the bot still told agents "I'll get back to you
// today with a number" about houses only Matt prices, promised calls that never
// happened, checked with partners and teams we don't have, and said it had
// talked to people it hadn't. Names, streets and words are invented.
const LARKSPUR = { id: "lk1", contactId: "c1", address: "88 Larkspur Ln, Tacoma, WA 98404", status: "draft", cashAmount: null,
  createdAt: new Date(NOW - 86400000).toISOString(), autoUnderwrite: { draftOnly: true, held: ["ready for your comps — the app made the draft, you price it"] } };
const claimRun = async (drafts, { offers = [LARKSPUR], events = [], message = "any update on Larkspur?", saved = AUTO_SAVED, tags = ["agent"], deals = null } = {}) => {
  _resetJobs();
  const { client } = ghlStubFor(tags);
  const store = fakeStore();
  store.listOffers = async () => offers;
  if (deals) store.listDeals = async () => deals;
  store.events.set("LOC|c1", events.map((e, i) => ({ contactId: "c1", dedupeKey: `seed:${i}`, ...e })));
  const calls = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved, store, contactId: "c1", message, sendsEnabled: true,
    deps: { draft: async (args) => { calls.push(args); return drafts[Math.min(calls.length, drafts.length) - 1]; }, now: () => NOW, random: () => 0 },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  return { d: await store.getReplyDraft(job.draftId), calls };
};
const onLarkspur = (reply) => ({ ...DRAFT, propertyAddress: "88 Larkspur Ln", reply });
const daysAgo = (n) => new Date(NOW - n * 86400000).toISOString();

test("a reply that says I'll get back to you today with a number on a house Matt hasn't priced is rewritten", async () => {
  const { d, calls } = await claimRun([
    onLarkspur("Thanks Rory, I'll get back to you today with a number on Larkspur."),
    onLarkspur("Thanks Rory. What would the seller take?"),
  ]);
  assert.equal(calls.length, 2, "one redraft");
  assert.match(calls[1].fix.join(" · "), /no number yet \(priced by hand\)/);
  assert.equal(d.reply, "Thanks Rory. What would the seller take?");
  assert.equal(d.status, "scheduled", d.autoSend.reason);
});

test("the bot doesn't promise a number today on a house Matt is pricing, even after one redraft", async () => {
  const { d, calls } = await claimRun([
    onLarkspur("Should have something for you today on Larkspur."),
    onLarkspur("Still working through the numbers, I'll text you where we'd land this afternoon."),
  ]);
  assert.equal(calls.length, 2);
  assert.equal(d.status, "draft");
  assert.equal(d.reply, "Should have something for you today on Larkspur.", "the first draft stands for Matt");
  assert.match(d.autoSend.reason, /^needs a person: the draft promises a number/);
});

test("a reply that asks what the seller would take on an unpriced house sends", async () => {
  const { d, calls } = await claimRun([onLarkspur("What would the seller take on Larkspur?")]);
  assert.equal(calls.length, 1);
  assert.deepEqual(d.flags, []);
  assert.equal(d.status, "scheduled", d.autoSend.reason);
});

test("a reply on a house whose number went out may say we're at that number", async () => {
  const { d } = await claimRun([{ ...DRAFT, reply: "We're at 410k on 12 Elm. I can text you where it stands on our side by Friday." }],
    { offers: OFFERS, message: "where are you on 12 Elm?", saved: { ...AUTO_SAVED, autoUnderwriteMode: "draft" } });
  assert.deepEqual(d.flags, []);
  assert.equal(d.status, "scheduled", d.autoSend.reason);
});

test("after a call we promised never happened, the next 'calling you shortly' waits for Matt", async () => {
  const promised = { type: "promise_made", at: daysAgo(3), data: { what: "call", draftId: "x1" } };
  const { d, calls } = await claimRun([{ ...DRAFT, reply: "Sorry for the wait, I'll be calling you shortly." }], { offers: OFFERS, events: [promised], message: "still there?" });
  assert.equal(calls.length, 1, "a call we owe is never rewritten away");
  assert.equal(d.status, "draft");
  assert.match(d.autoSend.reason, /promised them a call that didn't happen/);
});

// Until 2026-11-10 a new call promise after a call that connected sent.
// Now the bot promises no call at all: it is written once more without one.
test("after the call connected, a new call promise is written once more without it", async () => {
  const events = [
    { type: "promise_made", at: daysAgo(3), data: { what: "call", draftId: "x1" } },
    { type: "call_summary", at: daysAgo(2), data: { durationSec: 300, transcribed: true, summary: "talked through the house" } },
  ];
  const { d, calls } = await claimRun([
    { ...DRAFT, reply: "Good talking Tuesday. I'll give you a call tomorrow on 12 Elm." },
    { ...DRAFT, reply: "Good talking Tuesday. Call me whenever, or text here." },
  ], { offers: OFFERS, events, message: "still there?" });
  assert.equal(calls.length, 2);
  assert.deepEqual(d.flags, []);
  assert.equal(d.reply, "Good talking Tuesday. Call me whenever, or text here.");
  assert.equal(d.status, "scheduled", d.autoSend.reason);
});

// Matt, 2026-11-10: 27 calls promised since 10/23, 1 connected. A prompt
// rule alone has failed before, so the gate holds the words.
test("a draft that promises a call is held and written again", async () => {
  const { d, calls } = await claimRun([
    { ...DRAFT, reply: "Thanks, let me give you a quick call on that." },
    { ...DRAFT, reply: "Thanks, that helps. Call me whenever, or text here." },
  ], { offers: OFFERS, message: "what's the plan on 12 Elm?" });
  assert.equal(calls.length, 2, "one redraft");
  assert.match(calls[1].fix.join(" · "), /promises, asks for or sets a time for a call \("let me give you a quick call"\).*Call me whenever, or text here\./);
  assert.equal(d.reply, "Thanks, that helps. Call me whenever, or text here.");
  assert.equal(d.status, "scheduled", d.autoSend.reason);
});

// The prompt sets needsHuman where it used to promise a call, so the
// rewrite runs there too; what the model asked for stays on the draft.
test("a draft the model sent to a person that promises a call is still written again, and keeps its reason for Matt", async () => {
  const { d, calls } = await claimRun([
    { ...DRAFT, needsHuman: true, humanReason: "they asked about the inspection window", reply: "Good question, I'll call you this afternoon on it." },
    { ...DRAFT, needsHuman: true, humanReason: "they asked about the inspection window", reply: "Good question. Call me whenever, or text here." },
  ], { offers: OFFERS, message: "how long an inspection window on 12 Elm?" });
  assert.equal(calls.length, 2);
  assert.equal(d.reply, "Good question. Call me whenever, or text here.");
  assert.equal(d.needsHuman, true);
  assert.equal(d.humanReason, "they asked about the inspection window");
});

test("a draft that still promises a call after the redraft waits for Matt with the first words", async () => {
  const { d, calls } = await claimRun([
    { ...DRAFT, reply: "Let's hop on a call tomorrow about 12 Elm." },
    { ...DRAFT, reply: "Does Thursday at 2 work for a quick call?" },
  ], { offers: OFFERS, message: "any update on 12 Elm?" });
  assert.equal(calls.length, 2);
  assert.equal(d.status, "draft");
  assert.equal(d.reply, "Let's hop on a call tomorrow about 12 Elm.", "the first draft stands for Matt");
  assert.match(d.autoSend.reason, /^needs a person: the draft promises, asks for or sets a time for a call/);
});

test("'call me whenever' is not a promise: the gate lets it through", () => {
  for (const reply of ["Call me whenever, or text here.", "Good question. Call or text anytime.", "Talk soon."]) {
    const g = gate({ reply });
    assert.ok(!g.flags.some((f) => /a time for a call/.test(f)), `${reply}: ${g.flags.join(" · ")}`);
  }
  assert.match(gate({ reply: "I'll call you tomorrow about 12 Elm." }).flags.join(" · "), /promises, asks for or sets a time for a call/);
  // The walkthrough reminder names a time already set; its gate is told so.
  assert.ok(!gate({ reply: "Does tomorrow at 10 still work?" }, { callCheck: false }).flags.some((f) => /a time for a call/.test(f)));
});

test("a reply that says let me run it by my partner is rewritten", async () => {
  const { d, calls } = await claimRun([
    { ...DRAFT, reply: "Good question on 12 Elm. Let me run it by my partner and circle back." },
    { ...DRAFT, reply: "Good question on 12 Elm. Our 410k stands as-is; what would the seller need?" },
  ], { offers: OFFERS, message: "any flexibility on 12 Elm?" });
  assert.equal(calls.length, 2);
  assert.match(calls[1].fix.join(" · "), /"my partner" — there's no partner, team or underwriter/);
  assert.equal(d.status, "scheduled", d.autoSend.reason);
});

test("a reply that says we connected with the owner when no call was made is held", async () => {
  const claim = { ...DRAFT, reply: "Glad we connected with the owner. Our 410k on 12 Elm stands." };
  const { d, calls } = await claimRun([claim, { ...claim, reply: "Like we talked about, our 410k on 12 Elm stands." }], { offers: OFFERS, message: "still at 410?" });
  assert.equal(calls.length, 2, "one redraft");
  assert.equal(d.status, "draft");
  assert.match(d.autoSend.reason, /"we connected" — no call with them on record/);
});

test("a reply that mentions the investor's own partner sends", async () => {
  const { d } = await claimRun([{ ...INVESTOR_DRAFT, reply: "Sure, bring your partner. It's at 445k." }],
    { offers: [], tags: ["investor-active"], deals: [DEAL], saved: SAVED, message: "can my partner see it too?" });
  assert.equal(d.party, "investor");
  assert.deepEqual(d.flags, [], d.flags.join(" · "));
  assert.equal(d.autoSendable, true);
});

test("a reply that says it emailed the offer holds when no action ran", async () => {
  const { d } = await claimRun([onLarkspur("Just emailed it over, check your inbox.")], { message: "did you send it?" });
  assert.equal(d.status, "draft");
  assert.match(d.autoSend.reason, /^needs a person: the draft says something was emailed, and nothing was/);
});

test("a reply that says our offer went over holds when it never went, and stands on a house where it did", async () => {
  const never = await claimRun([onLarkspur("Just sent our offer over on Larkspur, let me know what the seller thinks.")], { message: "did you send it?" });
  assert.equal(never.d.status, "draft");
  assert.match(never.d.autoSend.reason, /^needs a person: the draft says "Just sent our offer" — nothing went out on it/);
  const went = await claimRun([{ ...DRAFT, reply: "We sent our offer over on 12 Elm last month at 410k. Any word from the seller?" }],
    { offers: OFFERS, message: "remind me where you were on 12 Elm?" });
  assert.deepEqual(went.d.flags, [], went.d.flags.join(" · "));
  assert.equal(went.d.status, "scheduled", went.d.autoSend.reason);
});

// The written offer went out by text last month; that doesn't make "just
// emailed it" true today. Only an email in this run does (the model can't send mail).
test("a reply that says it emailed something holds when no action ran, even on a house whose offer went before", async () => {
  const { d } = await claimRun([{ ...DRAFT, reply: "Just emailed it over, check your inbox." }], { offers: OFFERS, message: "can you send it again?" });
  assert.equal(d.status, "draft");
  assert.match(d.autoSend.reason, /^needs a person: the draft says something was emailed, and nothing was/);
});

test("an investor reply that says the deal was emailed holds when nothing was", async () => {
  const { d } = await claimRun([{ ...INVESTOR_DRAFT, reply: "Emailed you the package on 54th, check your inbox." }],
    { offers: [], tags: ["investor-active"], deals: [DEAL], saved: SAVED, message: "can you email me the package?" });
  assert.equal(d.party, "investor");
  assert.equal(d.status, "draft");
  assert.match(d.flags.join(" · "), /the draft says something was emailed, and nothing was/);
  assert.match(d.autoSend.reason, /^needs a person: the draft says something was emailed, and nothing was/);
});

// Booking the call we owe is how it gets kept: the reply confirming the slot
// they picked says we'll call then, and that is not a second promise.
import { CALL_OWED_FLAG } from "./shared/reply-claims.js";
test("a reply confirming the time they picked for the call we owe isn't held as a second call promise", () => {
  const confirm = { reply: "You're set for Wed at 10:30, I'll give you a call then.", chosenSlot: "2026-11-11T18:30:00.000Z" };
  assert.ok(!gate(confirm, { callOwedUnkept: true }).flags.includes(CALL_OWED_FLAG), "the booked slot is the call");
  assert.ok(gate({ reply: confirm.reply }, { callOwedUnkept: true }).flags.includes(CALL_OWED_FLAG), "with no slot picked it's another promise");
});

test("the gate's new checks flag nothing a caller doesn't pass in", () => {
  // Matt's own canned replies (the desk-first showing answer) are his words.
  const g = gate({ reply: "Let me get you a number on 88 Larkspur Ln and we'll see if it's worth going further.", deskFirst: "unpriced" }, { numberUnpriced: true });
  assert.deepEqual(g.flags, []);
  assert.deepEqual(gate({ reply: "Should have something for you today." }).flags, [], "no inputs, no new flag");
  assert.match(gate({ reply: "Should have something for you today." }, { numberUnpriced: true }).flags.join(" · "), /no number yet/);
});


/* ---------- passes, goodbyes and what the bot says about us (the 2026-11-09 audit) ---------- */

import { NEXT_ONE_QUESTION } from "./shared/flip-read.js";
import { needsMattKind, PRICE_WAIT_HOURS } from "./shared/needs-matt.js";
import { WHOLESALE_ASK_FLAG } from "./shared/partner-terms.js";

// A far counter, with the model's read of their number given.
const farCounterAt = async ({ offer = NEGOTIATION_OFFER, message, counterAmount, store: given = null }) => {
  _resetJobs();
  const { client, calls } = ghlStubFor(["agent", "tier-1"]);
  const store = given || negotiationStore(offer);
  const statuses = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true, message,
    deps: {
      draft: async () => ({ ...DRAFT, intent: "counter", confidence: "high", counterAmount, propertyAddress: "12 Elm St",
        reply: "Thanks for checking. Let me look at it again and come back to you." }),
      setOfferStatus: async ({ status }) => { statuses.push(status); return { ok: true, address: offer.address, status }; },
    },
  });
  await settle();
  return { job, d: await store.getReplyDraft(job.draftId), statuses, calls };
};

// Since the 10/20 goodbye fix the too-far-apart text still went to three
// agents who had never seen a number of ours: our offer was priced, never
// sent. Their number against ours is a decision: float ours, or pass.
test("an agent who names the seller's 755 before we ever sent our number gets no goodbye and the draft waits for Matt", async () => {
  const unsent = { ...NEGOTIATION_OFFER, status: "new" };
  const { job, d, statuses, calls } = await farCounterAt({ offer: unsent, message: "Seller needs 755 on 12 Elm.", counterAmount: 755000 });
  assert.equal(job.status, "done", job.error);
  assert.doesNotMatch(d.reply, /didn't work out for us|too far apart/);
  assert.equal(d.status, "draft", d.autoSend?.reason);
  assert.equal(d.needsHuman, true);
  assert.match(d.humanReason, /their 755K vs our unsent 300K on 12 Elm St: float ours or pass/);
  assert.ok(!statuses.includes("passed") && !statuses.includes("countered"), `nothing filed: ${statuses}`);
  assert.ok(!calls.some(([m, p]) => m === "POST" && p === "/conversations/messages"), "nothing went to them");
  assert.deepEqual(d.unsentCounter, { offerId: "o1", theirs: 755000, ours: 300000 });
  // A day on, it's a price card in Needs Matt.
  const waited = { ...d, createdAt: new Date(Date.now() - (PRICE_WAIT_HOURS + 1) * 3600000).toISOString() };
  assert.equal(needsMattKind({ kind: "draft_waiting", draftId: d.id }, { draftsById: new Map([[d.id, waited]]) }), "price");

  // Floated by text (the stamp the realm check leaves when it goes): the goodbye stands.
  const floated = await farCounterAt({ offer: { ...unsent, floatSentAt: new Date(Date.now() - 86400000).toISOString() }, message: "Seller needs 755 on 12 Elm.", counterAmount: 755000 });
  assert.match(floated.d.reply, /too far apart on this one, so I'll pass/);
});

// A reply files their number as "countered" on a row that never went out
// (setOfferStatus picks a `new` offer), so a first number of theirs inside the
// pass line left the house countered with nothing of ours sent, and their next,
// firmer number drew the goodbye all the same.
test("an agent whose first number marked our unsent offer countered still gets no goodbye on her next one", async () => {
  const at = new Date(Date.now() - 86400000).toISOString();
  const countered = { ...NEGOTIATION_OFFER, status: "countered", statusAt: at,
    statusHistory: [{ status: "new", ts: at }, { status: "countered", ts: at, amount: 330000 }] };
  const { d, statuses } = await farCounterAt({ offer: countered, message: "Seller is firm at 755 on 12 Elm.", counterAmount: 755000 });
  assert.doesNotMatch(d.reply, /didn't work out for us|too far apart/);
  assert.equal(d.needsHuman, true);
  assert.match(d.humanReason, /their 755K vs our unsent 300K on 12 Elm St: float ours or pass/);
  assert.ok(!statuses.includes("passed"), `nothing filed: ${statuses}`);
  // Sent first, then countered: they've seen it, and the goodbye stands.
  const sentFirst = { ...countered, statusHistory: [{ status: "new", ts: at }, { status: "sent", ts: at }, { status: "countered", ts: at, amount: 330000 }] };
  assert.match((await farCounterAt({ offer: sentFirst, message: "Seller is firm at 755 on 12 Elm.", counterAmount: 755000 })).d.reply, /too far apart on this one, so I'll pass/);
});

test("a rival's last offer the agent mentions is not their counter, so it draws no goodbye", async () => {
  const { d, statuses } = await farCounterAt({ message: "The last offer was at 575 and it fell through.", counterAmount: 575000 });
  assert.doesNotMatch(d.reply, /too far apart on this one/);
  assert.equal(d.counterAmount, null, "no counter of theirs on the draft");
  assert.ok(!statuses.includes("passed"), `nothing filed: ${statuses}`);
  assert.notEqual(d.status, "sent");
});

test("what the seller owes on a house we never priced is not filed as their number", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "Seller still owes around 310 on 12 Elm and wants out.",
    deps: { draft: async () => ({ ...DRAFT, intent: "counter", confidence: "high", counterAmount: 310, propertyAddress: "12 Elm St",
      reply: "Thanks, that helps. What kind of work does it need?" }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.ok(!(Number(d.counterAmount) > 0), `no counter of theirs: ${d.counterAmount}`);
});

test("the too-far-apart goodbye ends by asking for their next fixer", async () => {
  const { d, statuses } = await farCounterAt({ message: "Seller says 450k is the lowest she'll go on 12 Elm.", counterAmount: 450000 });
  assert.match(d.reply, /too far apart on this one, so I'll pass/);
  assert.match(d.reply, /Got anything else that needs work or would be a good flip\?$/, "the voice branch's closing ask, the NEXT ONE question in its words");
  assert.doesNotMatch(d.reply, /keep me in mind|I'm here/i);
  assert.doesNotMatch(d.reply, /[—–!]/, "no dashes, no exclamation marks");
  assert.ok(statuses.includes("passed"));
});

// The 2026-11-23 audit (neg-3): the goodbye went out within minutes to
// agents who had only told us where the seller was, not that it was final.
// Our number stands (the counter hold) or the draft waits for Matt; the
// goodbye is for a final no, or a number out of reach (Matt, 2026-09-16).
test("an agent who names the seller's number without saying it's final doesn't get the goodbye", async () => {
  const { d, statuses } = await farCounterAt({ message: "Seller says 420k is where they'd like to be on 12 Elm.", counterAmount: 420000 });
  assert.doesNotMatch(d.reply, /too far apart/);
  assert.ok(!statuses.includes("passed"), `nothing filed as a pass: ${statuses}`);
  assert.notEqual(d.intent, "rejection", d.summary);
  assert.ok(d.counterHold || d.needsHuman || d.status === "draft", `our number holds, or it waits for Matt: ${d.status} ${d.autoSend?.reason}`);
});

test("an agent who says the seller won't go any lower still gets the goodbye", async () => {
  const { d, statuses } = await farCounterAt({ message: "Seller won't go any lower than 420k on 12 Elm.", counterAmount: 420000 });
  assert.match(d.reply, /too far apart on this one, so I'll pass/);
  assert.ok(statuses.includes("passed"));
});

// Answers to the 11/4 hand sweep (the wording here is invented): we asked
// whether the seller had softened on a house we'd passed on, the agent asked
// for an LOI, and got "we've moved on".
const BIRCH = "77 Birch Ln, Kent, WA 98031";
const passedBirch = { id: "o-birch", locationId: "LOC", contactId: "c1", address: BIRCH, cashAmount: 300000, status: "we_passed",
  statusAt: new Date(Date.now() - 6 * 86400000).toISOString(), createdAt: new Date(Date.now() - 20 * 86400000).toISOString() };
const secondLookRun = async ({ ours, theirs, draft = {} }) => {
  _resetJobs();
  const client = withMessages(ghlStubFor(["agent"]).client, [
    { direction: "outbound", dateAdded: hoursAgo(26), body: ours },
    { direction: "inbound", dateAdded: hoursAgo(1), body: theirs },
  ]);
  const store = fakeStore();
  store.listOffers = async () => [passedBirch];
  store.getOffer = async () => passedBirch;
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true, message: theirs,
    deps: { draft: async () => ({ ...DRAFT, intent: "question", confidence: "high", needsHuman: false, propertyAddress: BIRCH,
      reply: "Thanks, but we've moved on from that one. Have anything else that needs work or would be a good flip?", ...draft }) },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  return store.getReplyDraft(job.draftId);
};

test("after we ask if the seller has softened on a house we passed, her ask for an LOI waits for Matt", async () => {
  const d = await secondLookRun({ ours: "Hey, any movement from the seller on 77 Birch? Have they softened at all?", theirs: "Actually yes, can you send over an LOI?" });
  assert.equal(d.status, "draft", d.autoSend?.reason);
  assert.equal(d.askedAfterPass?.offerId, "o-birch");
  assert.match(d.humanReason, /we asked them about 77 Birch Ln after our pass: reopen or pass/);
  assert.match(d.autoSend.reason, /after our pass/);
});

test("with no ask of ours, a mention of the passed house still gets the moved-on line", async () => {
  const d = await secondLookRun({ ours: "Thanks for the update on 77 Birch, appreciate it.", theirs: "Seller still wants 450 on it if you change your mind" });
  assert.equal(d.askedAfterPass, undefined);
  assert.doesNotMatch(d.humanReason || "", /after our pass/);
  assert.match(d.reply, /moved on/);
});

test("askedAfterOurPass reads our newest text about the house after the pass, and their LOI ask, offer or number", async () => {
  const { askedAfterOurPass } = await import("./reply-agent.js");
  const now = Date.now();
  const line = (h, who, text) => `[${new Date(now - h * 3600000).toISOString().slice(0, 16).replace("T", " ")}] ${who} sms: ${text}`;
  const t = (...lines) => lines.join("\n");
  const offers = [passedBirch];
  const ask = line(26, "US", "Is 77 Birch still available?");
  assert.equal(askedAfterOurPass({ offers, transcript: t(ask), message: "It is, seller would do 410", now })?.offerId, "o-birch");
  assert.equal(askedAfterOurPass({ offers, transcript: t(line(26, "US", "Would you be open to a second look on 77 Birch?")), message: "Sure, write it up", now })?.offerId, "o-birch");
  // Their answer that asks nothing and names no number: the moved-on line stands.
  assert.equal(askedAfterOurPass({ offers, transcript: t(ask), message: "Yes it's still on the market", now }), null);
  // Our newest text about it didn't ask.
  assert.equal(askedAfterOurPass({ offers, transcript: t(ask, line(20, "US", "Thanks, appreciate you on 77 Birch.")), message: "Seller would do 410", now }), null);
  // The ask came before our pass, or more than 14 days ago.
  assert.equal(askedAfterOurPass({ offers, transcript: t(line(24 * 7, "US", "Any movement from the seller on 77 Birch?")), message: "Seller would do 410", now }), null);
  assert.equal(askedAfterOurPass({ offers: [{ ...passedBirch, statusAt: new Date(now - 20 * 86400000).toISOString() }],
    transcript: t(line(24 * 15, "US", "Any movement from the seller on 77 Birch?")), message: "Seller would do 410", now }), null);
  // Their only house: an ask that names no street is about it.
  assert.equal(askedAfterOurPass({ offers, transcript: t(line(26, "US", "Has the seller softened at all?")), message: "Can you send an LOI?", now })?.offerId, "o-birch");
  assert.equal(askedAfterOurPass({ offers: [], transcript: t(ask), message: "Seller would do 410", now }), null);
});

// 50 threads got a buy box made up on the spot ("any price range", every
// area, bank-owned is fine). What we buy is a fixed fact, said the same way.
test("an agent who asks what we buy hears single-family that needs real work under about a million, and that we pass on bank-owned", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  let seen;
  const saved = { ...STARTER_SAVED, outreachAutopilot: { counties: ["King, WA", "Thurston, WA", "Deschutes, OR"] } };
  const { job } = await startReply({
    client, locationId: "LOC", saved, store: fakeStore(), contactId: "c1", message: "What's your buy box? Price point and areas?",
    deps: { draft: async (args) => { seen = args; return { ...DRAFT, intent: "question", reply: "Single-family that needs real work, under about a million." }; } },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  // In the system message, where it reaches the model whole (2026-12-10).
  const { system } = promptFor(seen);
  assert.match(system, /WHAT WE BUY: single-family houses that need work, under about a million, in King and Thurston counties in Washington and around Bend \(Deschutes County\) in Oregon\. The work has to be real, more than a refresh\./);
  assert.match(system, /We pass on mobile homes, short sales, bank-owned, wholesaler deals and condos/);
  assert.match(system, /rural houses on 2\+ acres are usually out/);
  assert.match(system, /Never say we take any other kind of house/);
  assert.ok(system.indexOf("WHAT WE BUY:") > system.indexOf("THE GOAL, IN ORDER"), "it follows the goal rule");
});

// Matt's desk-first rule (2026-11-04) said "is the number we sent in the
// realm?" on a house whose number had never gone out.
test("a showing offer on a house whose number never went out doesn't say the number we sent", async () => {
  const QUAIL = "33 Quail Run Rd, Kent, WA 98031";
  const run = async (offer) => {
    _resetJobs();
    const { client } = ghlStubFor(["agent"]);
    const store = fakeStore();
    store.listOffers = async () => [offer];
    store.getOffer = async () => offer;
    const { job } = await startReply({
      client, locationId: "LOC", saved: { ...STARTER_SAVED, autoUnderwriteMode: "draft" }, store, contactId: "c1", sendsEnabled: true,
      message: "Happy to set up a showing on it this week.",
      deps: {
        // Read as a question: a scheduling read on a priced house is still the notify-only path's.
        draft: async () => ({ ...DRAFT, intent: "question", confidence: "high", needsHuman: false, propertyAddress: QUAIL, reply: "Thanks, what work does it need?" }),
        startUnderwrite: async () => ({ job: { id: "uw-x" } }),
      },
    });
    await settle();
    assert.equal(job.status, "done", job.error);
    return store.getReplyDraft(job.draftId);
  };
  const base = { id: "o-q", locationId: "LOC", contactId: "c1", address: QUAIL, cashAmount: 610000, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  const unsent = await run({ ...base, status: "new" });
  assert.doesNotMatch(unsent.reply, /the number we sent/);
  assert.equal(unsent.deskFirst, "unpriced");
  assert.match(unsent.reply, /let me get you a number on 33 Quail Run Rd/);
  const sent = await run({ ...base, status: "sent", sends: [{ ts: new Date().toISOString(), channels: ["sms"] }] });
  assert.equal(sent.deskFirst, "priced");
  // The voice rewrite's words for the priced reply (deskFirstReply, 2026-11-09).
  assert.match(sent.reply, /Is the number I sent on 33 Quail Run Rd in the realm/);
});

test("a Bend agent who offers to represent us hears OREF forms, and a reply that says NWMLS waits", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  let seen;
  const JUNIPER = "61 NW Juniper Ln, Bend, OR 97703";
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: `Happy to be your buyer's agent on ${JUNIPER} if you want to write something.`,
    deps: { draft: async (args) => { seen = seen || args; return { ...DRAFT, intent: "question", confidence: "high", propertyAddress: JUNIPER,
      reply: "Yes, please represent us. Write it up on NWMLS forms for our signature." }; } },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.match(seen.context.text, /NWMLS forms \(OREF forms for an Oregon house\)/);
  const d = await store.getReplyDraft(job.draftId);
  assert.ok(d.flags.some((f) => /NWMLS about an Oregon house/.test(f)), d.flags.join(" · "));
  assert.notEqual(d.status, "sent");
  assert.notEqual(d.status, "scheduled");
});

// Three sev-3 threads were told "we close ourselves, no assignments".
test("an agent who says she won't work with wholesalers gets no 'we close ourselves'; the reply waits for Matt", async () => {
  _resetJobs();
  const { client, calls } = ghlStubFor(["agent"]);
  const store = fakeStore();
  let seen;
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "Just so you know, my seller won't work with wholesalers. Are you the end buyer on 12 Elm?",
    deps: { draft: async (args) => { seen = seen || args; return { ...DRAFT, intent: "question", confidence: "high", needsHuman: false,
      reply: "We close ourselves, no assignments. Happy to send proof of funds." }; } },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.match(seen.context.text, /WHOLESALE QUESTION: they asked whether we wholesale or assign/);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.status, "draft", d.autoSend?.reason);
  assert.ok(d.flags.includes(WHOLESALE_ASK_FLAG), d.flags.join(" · "));
  assert.ok(d.flags.some((f) => /we close ourselves/i.test(f)), d.flags.join(" · "));
  assert.match(d.humanReason, /they asked if we wholesale: your answer/);
  assert.ok(d.asksWholesale?.phrase);
  assert.ok(!calls.some(([m, p]) => m === "POST" && p === "/conversations/messages"), "nothing went to them");
});

/* ---------- "are you a bot?" (shared/check-in.js, 2026-11-09) ---------- */

// The saved "I'm an assistant on Matt's team" went out in 9 threads. Matt
// answers this himself: the reply waits for him, and a text that only asks
// is never read as an opt-out. Invented wording.
import { buildSystemPrompt } from "./conversation-prompt.js";
import { BOT_ASK_FLAG } from "./shared/check-in.js";

test("a reply that only asks are you a bot doesn't tag them as an opt-out", async () => {
  _resetJobs();
  const { client, tags } = ghlStub();
  const store = fakeStore();
  const { job } = await startReply({ client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "Are you a bot?", sendsEnabled: true,
    deps: { draft: async () => ({ intent: "opt_out", confidence: "high", needsHuman: false, humanReason: "", reply: "", summary: "They asked if this is a bot.", propertyAddress: "", counterAmount: 0 }) } });
  await settle(); await settle();
  assert.notEqual(job.intent, "opt_out", job.heldReason || job.error || "");
  assert.equal(tags.filter(([m, t]) => m === "POST" && (t || []).some((x) => /dnc|stop/i.test(x))).length, 0, JSON.stringify(tags));
  const events = await store.listContactEvents("LOC", "c1", {});
  assert.equal(events.some((e) => e.type === "unsubscribed"), false);
  const d = [...store.rows.values()].find((x) => x.contactId === "c1");
  assert.ok(d, "a draft waits for Matt");
  assert.equal(d.needsHuman, true);
  assert.ok((d.flags || []).includes(BOT_ASK_FLAG), (d.flags || []).join(" · "));
  // "Is this a bot? stop texting me" is still a stop.
  _resetJobs();
  const { client: c2, tags: t2 } = ghlStub();
  const { job: j2 } = await startReply({ client: c2, locationId: "LOC", saved: SAVED, store: fakeStore(), contactId: "c1", message: "Is this a bot? stop texting me", sendsEnabled: true,
    deps: { draft: async () => ({ intent: "opt_out", confidence: "high", needsHuman: false, humanReason: "", reply: "", summary: "Asked us to stop.", propertyAddress: "", counterAmount: 0 }) } });
  await settle(); await settle();
  assert.equal(j2.intent, "opt_out");
  assert.ok(t2.some(([m]) => m === "POST"), "tagged as before");
});

test("they asked whether this is a bot: no machine reply goes, the draft waits for Matt", async () => {
  _resetJobs();
  const { client } = ghlStub();
  const store = fakeStore();
  const { job } = await startReply({ client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "lol is this AI", sendsEnabled: true,
    deps: { draft: async () => ({ ...DRAFT, intent: "question", reply: "Ha, nope, it's me. Anything new on your end?", propertyAddress: "" }) } });
  await settle(); await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.status, "draft", "never scheduled");
  assert.equal(d.autoSendable, false);
  assert.equal(d.needsHuman, true);
  assert.equal(d.humanReason, "they asked if this is a bot");
  assert.ok(d.flags.includes(BOT_ASK_FLAG));
});

test("the bot never recites the saved answer to are you a bot", () => {
  const saved = "I'm an assistant who keeps up with these texts.";
  const p = buildSystemPrompt({ config: { persona: { name: "Matt", ifAskedIfBot: saved } }, party: "agent" });
  assert.equal(p.includes(saved), false);
  assert.match(p, /IDENTITY: if they ask whether you are a bot.*return an EMPTY reply, needsHuman true, humanReason "they asked if this is a bot"/);
  assert.match(p, /Never claim to be a person, never claim to be a bot/);
});


// Luxury lots (Matt, 2026-11-23: "don't price these, we will handle all
// underwriting on luxury stuff"). A homeowner the lot finder texted has no
// offer row, and the reply gate read "no row" as "the machine prices it", so a
// draft promising a number later today went through clean. The owner's prompt
// keeps the owner playbook and never takes the agent-worded pricing line.
import { MATT_PRICES_LINE } from "./conversation-context.js";
test("a lot owner's reply that promises a number is held", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["lot-owner", "lot-pocket-hillcrest"]);
  const store = fakeStore();
  let seen;
  const { job } = await startReply({
    client, locationId: "LOC", saved: { ...SAVED, lotFinder: { bot: "draft" } }, store, contactId: "c1", message: "What would you pay for it?", channel: "sms",
    deps: { draft: async (args) => { seen = args; return { ...DRAFT, intent: "question", propertyAddress: "",
      reply: "Good question, I'll have a number for you later today." }; } },
  });
  await settle(); await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.autoSendable, false);
  assert.match(d.flags.join(" · "), /no number yet/);
  assert.equal(JSON.stringify(seen).includes(MATT_PRICES_LINE), false, "the agent-worded pricing line stays out of an owner's prompt");
});

// The Slack ping for an owner who answered names the street (shared/slack-notify.js
// owner_answered), and the owner has no offer row to find it on: the reply
// event carries the street our first text was about.
test("a lot owner's answer is recorded with the street our first text asked about", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["lot-owner"]);
  const store = fakeStore();
  await store.appendContactEvents("LOC", "c1", [
    { type: "import", at: "2026-11-20T18:00:00.000Z", address: "9 Old Mill Rd", source: "lot-finder", dedupeKey: "imp" },
    { type: "lot_owner_queued", at: "2026-11-21T18:00:00.000Z", address: "4 Fenwick Ln", source: "lot-finder", dedupeKey: "q1", data: { step: "open" } },
  ]);
  const { job } = await startReply({
    client, locationId: "LOC", saved: { ...SAVED, lotFinder: { bot: "draft" } }, store, contactId: "c1", message: "Maybe, depends on the number", channel: "sms",
    deps: { draft: async () => ({ ...DRAFT, intent: "question", propertyAddress: "", reply: "Fair enough. What would you need to see?" }) },
  });
  await settle(); await settle();
  assert.equal(job.status, "done", job.error);
  const replied = (await store.listContactEvents("LOC", "c1")).filter((e) => e.type === "lot_owner_replied");
  assert.equal(replied.length, 1);
  assert.equal(replied[0].address, "4 Fenwick Ln");
  assert.equal(JSON.stringify(replied[0]).includes("depends on the number"), false, "never their words");
  assert.equal(replied[0].data.read, "price", "but what it amounts to, for the seller board");
});

// 2026-12-14: a list uploaded to GHL by hand has no text of ours on record,
// so its owners showed on the Luxury page with no house beside them.
test("an owner uploaded by hand answers with the street on their contact", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["lot-owner"]);
  const stub = client.call;
  client.call = async (path, opts = {}) => (/^\/contacts\/c1$/.test(path) && !opts.method
    ? { contact: { id: "c1", firstName: "Sam", lastName: "Lee", tags: ["lot-owner"], address1: "7 Alder St" } } : stub(path, opts));
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: { ...SAVED, lotFinder: { bot: "draft" } }, store, contactId: "c1", message: "Not for sale", channel: "sms",
    deps: { draft: async () => ({ ...DRAFT, intent: "rejection", propertyAddress: "", reply: "Understood, thanks for letting me know." }) },
  });
  await settle(); await settle();
  assert.equal(job.status, "done", job.error);
  const replied = (await store.listContactEvents("LOC", "c1")).filter((e) => e.type === "lot_owner_replied");
  assert.deepEqual(replied.map((e) => [e.address, e.data.read]), [["7 Alder St", "no"]]);
});


/* ---------- land we'd have turned down, a close-out on a house they handed us (2026-11-23 audit) ---------- */

import { needsMattKind as needsMattKindOf } from "./shared/needs-matt.js";
import { LANE_HOLD_FLAG } from "./shared/lane-holds.js";

// R7 / neg-8: "That's outside our lane… not land development" went to an
// agent whose land became a ~$4M contract only because Matt followed up.
test("an agent who offers a buildable lot doesn't get 'outside our lane', the reply waits for Matt", async () => {
  _resetJobs();
  const { client, calls } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "I have a buildable lot on 14 Hazel Way in Bellevue, owner wants a quiet sale. Interested?",
    deps: { draft: async () => ({ ...DRAFT, intent: "new_property", propertyAddress: "14 Hazel Way, Bellevue, WA 98004",
      reply: "Appreciate you thinking of me. That's outside our lane, we're not land development. Got anything that needs work?" }) },
  });
  await settle(); await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.notEqual(d.status, "sent");
  assert.notEqual(d.status, "scheduled");
  assert.ok(d.flags.includes(LANE_HOLD_FLAG), d.flags.join(" | "));
  assert.ok(!(d.actions || []).some((a) => a.type === "retire_unsent_offer"), "nothing closed on the house");
  assert.ok(!calls.some(([m, p]) => m === "POST" && p === "/conversations/messages"), "nothing went to them");
  assert.equal(needsMattKindOf({ kind: "draft_waiting", draftId: d.id, contactId: "c1" }, { draftsById: new Map([[d.id, d]]) }), "paper", "Needs Matt has it");
});

// R11: "Keep me in mind if anything rougher comes up" to an agent who had
// just told us the roof and the foundation.
test("an agent who tells us the roof and foundation are shot doesn't get the canned close-out", async () => {
  _resetJobs();
  const { client, calls } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const fixes = [];
  const { job } = await startReply({
    client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", sendsEnabled: true,
    message: "Roof is shot and the foundation has settled on 12 Elm.",
    deps: { draft: async ({ fix } = {}) => { if (fix) fixes.push(fix); return { ...DRAFT, intent: "deal_available", propertyAddress: "12 Elm St",
      reply: "Appreciate it. Keep me in mind if anything rougher comes up." }; } },
  });
  await settle(); await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.notEqual(d.status, "sent");
  assert.notEqual(d.status, "scheduled");
  assert.ok(d.flags.some((f) => /brushes off a house they handed us/.test(f)), d.flags.join(" | "));
  assert.ok(fixes.length <= 1, "one rewrite at most, asking for the details");
  assert.ok(!calls.some(([m, p]) => m === "POST" && p === "/conversations/messages"), "nothing went to them");
});

/* ---------- the float gate (2026-11-23 audit, neg-5) ---------- */

// Floats on houses the agent had called remodeled drew "not even close" and
// "stop wasting my time"; others followed our own condition question by a
// few minutes, before the agent could answer it.
const floatHouse = () => ({ id: "o-larch", address: "51 Larch St, Puyallup, WA 98371", contactId: "c1", cashAmount: 265000, status: "new", createdAt: new Date().toISOString(),
  autoUnderwrite: { passed: true, compsUsedCount: 4 } });
const tryFloat = async (drafts) => {
  _resetJobs();
  const client = withMessages(ghlStubFor(["agent"]).client, []);
  const offer = floatHouse();
  const store = fakeStore(drafts);
  store.listOffers = async () => [offer];
  let drafted = false;
  const r = await startProactive({
    client, locationId: "LOC", saved: PRICING_ON, store, contactId: "c1", kind: "realm_check", offer, sendsEnabled: true,
    deps: { draft: async () => { drafted = true; return { ...DRAFT, intent: "realm_check", reply: "We'd likely land around 265k as-is." }; } },
  });
  return { r, drafted };
};

test("an agent who called the house remodeled gets no machine number on it", async () => {
  const { r, drafted } = await tryFloat([{ id: "in1", locationId: "LOC", contactId: "c1", party: "agent", status: "sent", inbound: "It was fully remodeled last year, move-in ready.",
    reply: "Thanks for the heads up.", propertyAddress: "51 Larch St, Puyallup, WA 98371", createdAt: hoursAgo(20), sentAt: hoursAgo(20) }]);
  assert.equal(r.job, null);
  assert.match(String(r.skipped), /called it done/);
  assert.equal(drafted, false);
});

test("no machine number goes minutes after we asked about the house's condition", async () => {
  const { r, drafted } = await tryFloat([
    { id: "in1", locationId: "LOC", contactId: "c1", party: "agent", status: "sent", inbound: "Got a fixer on Larch St, seller wants out.",
      reply: "Is it big-ticket stuff like roof, foundation or systems, or more paint and flooring? And what's got the seller selling?",
      propertyAddress: "51 Larch St, Puyallup, WA 98371", createdAt: hoursAgo(0.2), sentAt: hoursAgo(0.1) },
  ]);
  assert.equal(r.job, null);
  assert.match(String(r.skipped), /asked about its condition/);
  assert.equal(drafted, false);
});

/* ---------- they asked our number, and the reply didn't give one (2026-11-23 audit, R1) ---------- */

import { owedPromises } from "./shared/promise-owed.js";
import { openPromises } from "./shared/promise-resolver.js";

test("an agent who asks what we'd pay and gets an answer with no number is owed one, and Matt hears about it", async () => {
  const asked = { ...openDraft(), party: "agent", inbound: "Seller is at 400. What would you offer on 12 Elm?", reply: "Thanks for the details. How soon is the seller hoping to close?", propertyAddress: "12 Elm St, Renton, WA" };
  const priced = { ...openDraft(), id: "d2", contactId: "c2", party: "agent", inbound: "What would you offer on 9 Oak?", reply: "We'd be around 310k as-is on 9 Oak.", propertyAddress: "9 Oak Ave, Kent, WA" };
  const store = fakeStore([asked, priced]);
  const client = { call: async () => ({ messageId: "m1" }) };
  await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d1", live: true });
  const made = await store.listContactEvents("LOC", "c1", { types: ["promise_made"] });
  assert.equal(made.length, 1, "their ask is a number we owe");
  assert.equal(made[0].data.what, "number");
  assert.equal(made[0].data.by, "their_ask");
  const events = made.map((e) => ({ ...e, contactId: "c1" }));
  assert.equal(owedPromises({ events, now: Date.now() + 25 * 3600000 }).length, 1, "a day on, a number owed (Needs Matt)");
  // Never the machine's "still working on it" text: we never said we would.
  assert.equal(openPromises(events, { now: Date.now() + 5 * 3600000 }).length, 0);
  // Our number in the answer: nothing owed.
  await sendReplyDraft({ client, store, locationId: "LOC", draftId: "d2", live: true });
  assert.equal((await store.listContactEvents("LOC", "c2", { types: ["promise_made"] })).length, 0);
});

test("an agent who asks our best after our offer went out on that house isn't logged as owed a new number", async () => {
  const asked = { ...openDraft(), party: "agent", inbound: "What's your best offer on 12 Elm?", reply: "We're holding where we are on it for now.", propertyAddress: "12 Elm St, Renton, WA" };
  const store = fakeStore([asked]);
  store.listOffers = async () => [{ id: "o-elm", contactId: "c1", address: "12 Elm St, Renton, WA", cashAmount: 300000, status: "sent", sends: [{ ts: new Date(Date.now() - 86400000).toISOString() }] }];
  await sendReplyDraft({ client: { call: async () => ({ messageId: "m1" }) }, store, locationId: "LOC", draftId: "d1", live: true });
  assert.equal((await store.listContactEvents("LOC", "c1", { types: ["promise_made"] })).length, 0, "our number is already out there: the counter hold's business");
});


/* ---------- buyers get answers, not promises (the 2026-11-23 buyer audit) ---------- */

import { handLines } from "./reply-agent.js";

const buyerClient = () => {
  const { client } = ghlStub();
  client.call = ((orig) => async (path, opts) => {
    if (/^\/contacts\/c1$/.test(path)) return { contact: { id: "c1", firstName: "Alex", lastName: "Buyer", tags: ["investor"] } };
    return orig(path, opts);
  })(client.call);
  return client;
};
const BUYER_DEAL = {
  id: "o1", address: "2010 NE 54th St, Seattle, WA 98105", cashAmount: 420000,
  calc: { inputs: { arv: 600000, repairs: 40000 } },
  snapshot: { comps: { result: { info: { beds: 3, baths: 2, sqft: 1440, yearBuilt: 1952 } } } },
  deal: { stage: "under_contract", contractPrice: 420000, assignmentFee: 25000, investors: [{ contactId: "c1", name: "Alex Buyer", status: "evaluating" }] },
};
const buyerStore = ({ room = true } = {}) => {
  const store = fakeStore();
  store.listDeals = async () => [BUYER_DEAL];
  store.listDatarooms = async () => (room ? [{ id: "r1", locationId: "LOC", offerId: "o1", status: "active", kind: "deal", snapshot: {} }] : []);
  return store;
};
const BUYER_SAVED = { ...SAVED, conversationAi: { enabled: true, parties: { investor: { autoSend: { enabled: true, intents: ["interested", "question"] } } } } };

// "Pulling the package together now" went 23 hours before the link did, on a
// deal that had a package the whole time.
// Unattended package links are the dial's Full (dispoAutopilot.autoInvite).
const BUYER_SAVED_FULL = { ...BUYER_SAVED, dispoAutopilot: { autoInvite: true } };
test("a buyer reply that offers the package on a deal that has one sends the link with it", async () => {
  _resetJobs();
  const store = buyerStore();
  const invites = [];
  const { job } = await startReply({ client: buyerClient(), locationId: "LOC", saved: BUYER_SAVED_FULL, store, contactId: "c1", message: "got photos on 54th?", channel: "sms", sendsEnabled: true,
    deps: {
      draft: async () => ({ ...DRAFT, intent: "interested", confidence: "high", reply: "Here are the photos on 54th.", propertyAddress: "2010 NE 54th St", counterAmount: 0 }),
      dataroomInviteGuard: async () => ({ ok: false, reason: "" }),
      issueDataroomInvite: async (a) => { invites.push(a); return { sent: true, address: "2010 NE 54th St" }; },
    } });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  const act = (d.actions || []).find((a) => a.type === "send_dataroom_invite");
  assert.ok(act, `the link was planned: ${(d.actions || []).map((a) => a.type)} · ${d.flags.join(" · ")}`);
  assert.equal(act.mode, "auto");
  assert.equal(invites[0]?.addressHint, BUYER_DEAL.address);
});

// What went wrong (2026-11-23 review of the buyer branch): the link went by
// itself with the dial on Normal, and a "here are the photos" reply could go
// with the link left waiting for a click.
test("with package links not set to go by themselves, a reply that says here's the package waits with its link", async () => {
  _resetJobs();
  const store = buyerStore();
  const invites = [];
  const { job } = await startReply({ client: buyerClient(), locationId: "LOC", saved: BUYER_SAVED, store, contactId: "c1", message: "got photos on 54th?", channel: "sms", sendsEnabled: true,
    deps: {
      draft: async () => ({ ...DRAFT, intent: "interested", confidence: "high", reply: "Here are the photos on 54th.", propertyAddress: "2010 NE 54th St", counterAmount: 0 }),
      dataroomInviteGuard: async () => ({ ok: false, reason: "" }),
      issueDataroomInvite: async (a) => { invites.push(a); return { sent: true }; },
    } });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(invites.length, 0, "no link went by itself");
  assert.equal(d.autoSend.decided, false);
  assert.match(d.autoSend.reason, /offers the package and the link waits for your Send/);
  assert.notEqual(d.status, "scheduled");
  assert.ok((d.actions || []).some((a) => a.type === "send_dataroom_invite" && a.mode === "ask"), "the link is one click away");
});

test("a reply that says here's the package to a buyer not on that deal yet waits for Matt", async () => {
  _resetJobs();
  const store = buyerStore();
  store.listDeals = async () => [{ ...BUYER_DEAL, deal: { ...BUYER_DEAL.deal, investors: [] } }];
  const invites = [];
  const { job } = await startReply({ client: buyerClient(), locationId: "LOC", saved: BUYER_SAVED_FULL, store, contactId: "c1", message: "got photos on 54th?", channel: "sms", sendsEnabled: true,
    deps: {
      draft: async () => ({ ...DRAFT, intent: "interested", confidence: "high", reply: "Here are the photos on 54th.", propertyAddress: "2010 NE 54th St", counterAmount: 0 }),
      dataroomInviteGuard: async () => ({ ok: false, reason: "" }),
      issueDataroomInvite: async (a) => { invites.push(a); return { sent: true }; },
    } });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(invites.length, 0);
  assert.equal(d.autoSend.decided, false, `held: ${d.autoSend.reason}`);
  assert.notEqual(d.status, "scheduled");
});

test("a buyer sent a link an hour ago gets no second one, even with an older link on the same room", async () => {
  _resetJobs();
  const store = buyerStore();
  const hourAgo = new Date(Date.now() - 3600000).toISOString();
  const tenDays = new Date(Date.now() - 10 * 86400000).toISOString();
  // Newest first, the way both store backends list them.
  store.listDataroomInvitesByContact = async () => [
    { id: "i2", dataroomId: "r1", contactId: "c1", sentAt: hourAgo, createdAt: hourAgo },
    { id: "i1", dataroomId: "r1", contactId: "c1", sentAt: tenDays, createdAt: tenDays },
  ];
  const invites = [];
  const { job } = await startReply({ client: buyerClient(), locationId: "LOC", saved: BUYER_SAVED_FULL, store, contactId: "c1", message: "photos on 54th again?", channel: "sms", sendsEnabled: true,
    deps: {
      draft: async () => ({ ...DRAFT, intent: "interested", confidence: "high", reply: "Here are the photos on 54th again.", propertyAddress: "2010 NE 54th St", counterAmount: 0 }),
      dataroomInviteGuard: async () => ({ ok: false, reason: "" }),
      issueDataroomInvite: async (a) => { invites.push(a); return { sent: true }; },
    } });
  await settle();
  assert.equal(invites.length, 0, "the link from an hour ago counts, not the one from ten days ago");
});

test("a buyer reply that promises photos on a deal with no package built waits for Matt", async () => {
  _resetJobs();
  const store = buyerStore({ room: false });
  const { job } = await startReply({ client: buyerClient(), locationId: "LOC", saved: BUYER_SAVED, store, contactId: "c1", message: "got photos on 54th?", channel: "sms", sendsEnabled: true,
    deps: { draft: async () => ({ ...DRAFT, intent: "interested", confidence: "high", reply: "Pulling the photos together now, will send shortly.", propertyAddress: "2010 NE 54th St", counterAmount: 0 }) } });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.autoSendable, false);
  assert.match(d.flags.join(" · "), /no package built for it/);
});

test("a buyer who asks about the alley on a deal that never said gets a reply held for Matt, not the package link", async () => {
  _resetJobs();
  const store = buyerStore();
  let redrafts = 0;
  const { job } = await startReply({ client: buyerClient(), locationId: "LOC", saved: BUYER_SAVED, store, contactId: "c1", message: "Is there alley access on 54th?", channel: "sms", sendsEnabled: true,
    deps: { draft: async (args) => { if (args.fix) redrafts++; return { ...DRAFT, intent: "question", confidence: "high", reply: "Good question, here's the package.", propertyAddress: "2010 NE 54th St", counterAmount: 0 }; } } });
  await settle();
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.autoSendable, false);
  assert.match(d.flags.join(" · "), /they asked alley access on 2010 NE 54th St and the deal record doesn't have it/);
  assert.equal(redrafts, 0, "no rewrite is paid for what isn't on file");
  assert.ok(!(d.actions || []).some((a) => a.type === "send_dataroom_invite" && a.mode === "auto"), "the link doesn't go in place of the answer");
});

test("a buyer who asks how many beds is told from the record, and the deal line carries the size", async () => {
  _resetJobs();
  const store = buyerStore();
  let seen;
  const { job } = await startReply({ client: buyerClient(), locationId: "LOC", saved: BUYER_SAVED, store, contactId: "c1", message: "How many beds on 54th?", channel: "sms", sendsEnabled: true,
    deps: { draft: async (args) => { seen = args; return { ...DRAFT, intent: "question", confidence: "high", reply: "3 bed, 2 bath.", propertyAddress: "2010 NE 54th St", counterAmount: 0 }; } } });
  await settle();
  assert.match(seen.context.text, /size: 3bd 2ba 1,440 sqft, built 1952/);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.autoSendable, true, d.flags.join(" · "));
});

test("a buyer who gave an email is never told deals only go out by text", () => {
  const g = evaluateReplyGates({ draft: { ...DRAFT, intent: "buybox_update", reply: "Got the email, but these go out by text." }, party: "investor", allowedAmounts: [],
    inboundMessage: "send deals to sam@example.com", buyer: { inbound: "send deals to sam@example.com", deal: null, prior: [] } });
  assert.equal(g.ok, false);
  assert.match(g.flags.join(" · "), /deals go by email too/);
});

test("a buyer reply that promises an answer from the park, or a second still-waiting, waits for Matt", () => {
  const park = evaluateReplyGates({ draft: { ...DRAFT, intent: "question", reply: "Let me check with the park and get back to you." }, party: "investor", allowedAmounts: [],
    inboundMessage: "is the lot rent going up?", buyer: { inbound: "is the lot rent going up?", deal: null, prior: [] } });
  assert.match(park.flags.join(" · "), /an answer from someone else/);
  const twice = evaluateReplyGates({ draft: { ...DRAFT, intent: "status_check", reply: "Still waiting on the seller, will let you know." }, party: "investor", allowedAmounts: [],
    inboundMessage: "any word?", buyer: { inbound: "any word?", deal: null, prior: [{ text: "Still waiting to hear on that one.", at: new Date().toISOString() }] } });
  assert.match(twice.flags.join(" · "), /still waiting a second time/);
  // An agent's reply is read as before.
  assert.equal(evaluateReplyGates({ draft: { ...DRAFT, reply: "Let me check with the seller." }, party: "agent", allowedAmounts: [410000], inboundMessage: "?" })
    .flags.some((f) => /someone else/.test(f)), false);
});

// Investor-engaged-5 #155: "pulling those photos together now" went 55
// minutes after Matt sent the photo link himself, past the 45-minute
// stand-aside, which only read the last text of ours.
test("Matt's text to a buyer in the last hour makes the bot stand aside, even after a machine text since", async () => {
  const at = (min) => new Date(Date.now() - min * 60000).toISOString().slice(0, 16).replace("T", " ");
  const transcript = [
    `[${at(70)}] THEM sms: interested, send photos`,
    `[${at(55)}] US sms: Here you go https://photos.example/abc`,
    `[${at(20)}] US sms: Walkthrough is Sat 10-12.`,
    `[${at(5)}] THEM sms: thanks, what's the ARV?`,
  ].join("\n");
  const store = fakeStore([{ id: "w", locationId: "LOC", contactId: "c1", status: "sent", sentText: "Walkthrough is Sat 10-12.", createdAt: iso(1000) }]);
  assert.equal(await humanHasThread({ store, locationId: "LOC", contactId: "c1", transcript, minutes: 45 }), null, "the last text of ours was the machine's");
  const hand = await handLines({ store, locationId: "LOC", contactId: "c1", transcript, minutes: 120 });
  assert.equal(hand.length, 1);
  assert.ok(hand[0].minutesAgo >= 54 && hand[0].minutesAgo <= 56);
  assert.match(hand[0].text, /photos\.example/);
  // Nothing of Matt's in two hours: nothing.
  assert.deepEqual(await handLines({ store, locationId: "LOC", contactId: "c1", transcript: `[${at(300)}] US sms: hi`, minutes: 120 }), []);
});

// Investor-on-deal-1 #15: a buyer said yes and asked for access, nobody
// answered for four days, and the house went to another buyer.
test("a buyer who says they'll take it puts a call-now ping in Needs Matt, and the reply waits for him", async () => {
  _resetJobs();
  const store = buyerStore();
  const { job } = await startReply({ client: buyerClient(), locationId: "LOC", saved: BUYER_SAVED, store, contactId: "c1", message: "I'll take 54th, what do you need from me?", channel: "sms", sendsEnabled: true,
    deps: { draft: async () => ({ ...DRAFT, intent: "wants_to_buy", confidence: "high", reply: "Great, let me confirm it's still available and get back to you today.", propertyAddress: "2010 NE 54th St", counterAmount: 0 }) } });
  await settle();
  assert.equal(job.status, "done", job.error);
  const [ping] = (await store.listContactEvents("LOC", "c1")).filter((e) => e.type === "call_wanted");
  assert.ok(ping, "Matt hears about it");
  assert.equal(ping.data.wants, "buy");
  assert.equal(ping.data.callNow, true);
  const d = await store.getReplyDraft(job.draftId);
  assert.notEqual(d.status, "sent");
  assert.equal(d.autoSendable, false);
});

test("a buyer who asks when they can see it, read as a question, still puts a call-now ping in", async () => {
  _resetJobs();
  const store = buyerStore();
  await startReply({ client: buyerClient(), locationId: "LOC", saved: BUYER_SAVED, store, contactId: "c1", message: "When can I see 54th?", channel: "sms", sendsEnabled: true,
    deps: { draft: async () => ({ ...DRAFT, intent: "question", confidence: "high", reply: "Which day works for you?", propertyAddress: "2010 NE 54th St", counterAmount: 0 }) } });
  await settle();
  const [ping] = (await store.listContactEvents("LOC", "c1")).filter((e) => e.type === "call_wanted");
  assert.equal(ping?.data?.wants, "walkthrough");
  assert.equal(ping?.data?.callNow, true);
});

// The 2026-11-23 buyer audit (dispo-13): "got the email, but these go out by
// text", and the partner never got a deal.
test("a buyer who names a partner to get deals puts a row in for Matt to add them, and nothing contacts the partner", async () => {
  _resetJobs();
  const store = buyerStore();
  const client = buyerClient();
  const { job } = await startReply({ client, locationId: "LOC", saved: BUYER_SAVED, store, contactId: "c1", message: "Send these to my partner Jo too, jo@example.com", channel: "sms", sendsEnabled: true,
    deps: { draft: async () => ({ ...DRAFT, intent: "looking_for_deals", confidence: "high", needsHuman: true, humanReason: "they want their partner added", reply: "Will do, thanks.", propertyAddress: "", counterAmount: 0 }) } });
  await settle();
  assert.equal(job.status, "done", job.error);
  const [ev] = (await store.listContactEvents("LOC", "c1")).filter((e) => e.type === "referral_mentioned");
  assert.ok(ev, "Matt gets the row");
  assert.equal(ev.party, "investor");
  assert.deepEqual([ev.data.name, ev.data.relation, ev.data.email, ev.data.buyer], ["Jo", "partner", "jo@example.com", true]);
  assert.equal(ev.data.phrase, undefined, "never their words");
});

const buyerThreadClient = (messages) => {
  const base = buyerClient();
  return { ...base, call: async (path, opts = {}) => {
    if (path.startsWith("/conversations/search")) return { conversations: [{ id: "cv1" }] };
    if (path.startsWith("/conversations/cv1/messages")) return { messages: { messages } };
    return base.call(path, opts);
  } };
};
const msgAgo = (id, direction, body, min) => ({ id, direction, messageType: "TYPE_SMS", body, dateAdded: new Date(Date.now() - min * 60000).toISOString() });

// Investor-engaged-5 #155: Matt texted the photo link, the buyer wrote back
// with their numbers 55 minutes later, and the bot answered by itself,
// promising the photos again.
test("a buyer Matt texted 50 minutes ago is left to Matt, not answered by the bot", async () => {
  _resetJobs();
  const store = buyerStore();
  const client = buyerThreadClient([
    msgAgo("m1", "inbound", "interested, got photos?", 70),
    msgAgo("m2", "outbound", "Here you go https://photos.example/abc", 50),
    msgAgo("m3", "inbound", "nice. what's the ARV on it?", 1),
  ]);
  const { job } = await startReply({ client, locationId: "LOC", saved: BUYER_SAVED, store, contactId: "c1", message: "nice. what's the ARV on it?", channel: "sms", sendsEnabled: true,
    deps: { draft: async () => ({ ...DRAFT, intent: "question", confidence: "high", reply: "ARV is around 600k.", propertyAddress: "2010 NE 54th St", counterAmount: 0 }) } });
  await settle();
  // The thread is his (the stand-aside that already held for 45 minutes on
  // the last text of ours): the bot holds, and nothing is sent.
  assert.equal(job.status, "held");
  assert.match(job.heldReason, /you replied to them 5\d minutes ago/);
  assert.equal(((await store.listReplyDrafts("LOC", { contactId: "c1" })) || []).filter((d) => d.status === "sent" || d.status === "scheduled").length, 0);
});

test("a buyer Matt sent the photo link to 90 minutes ago doesn't get the package link again from the bot", async () => {
  _resetJobs();
  const store = buyerStore();
  const client = buyerThreadClient([
    msgAgo("m1", "inbound", "interested, got photos?", 100),
    msgAgo("m2", "outbound", "Here you go https://photos.example/abc", 90),
    msgAgo("m3", "inbound", "thanks, what are the beds?", 1),
  ]);
  const invites = [];
  const { job } = await startReply({ client, locationId: "LOC", saved: BUYER_SAVED, store, contactId: "c1", message: "thanks, what are the beds?", channel: "sms", sendsEnabled: true,
    deps: {
      draft: async () => ({ ...DRAFT, intent: "interested", confidence: "high", reply: "3 bed, 2 bath. Here's the package too.", propertyAddress: "2010 NE 54th St", counterAmount: 0 }),
      dataroomInviteGuard: async () => ({ ok: true, address: BUYER_DEAL.address, score: 90 }),
      issueDataroomInvite: async (a) => { invites.push(a); return { sent: true, address: "2010 NE 54th St" }; },
    } });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(invites.length, 0, "no link went");
  assert.ok(!(d.actions || []).some((x) => x.type === "send_dataroom_invite" && x.mode === "auto"));
  assert.match(d.flags.join(" · "), /you sent them photos or a link 9\d minutes ago/);
});

// The package text the app sent itself is not Matt's hand: after the bot's
// own link, the buyer's next question is still the bot's to answer.
test("the package link the app texted a buyer doesn't make the bot stand aside as if Matt sent it", async () => {
  const { inviteMessage } = await import("./dataroom.js");
  const at = (min) => new Date(Date.now() - min * 60000).toISOString().slice(0, 16).replace("T", " ");
  const room = { address: "1820 Alder Way, Kentwood, WA 98000", snapshot: { numbers: { investorPrice: 250000 } } };
  for (const name of ["Dana Quill", ""]) {
    const sent = inviteMessage({ room, invite: { name }, link: "https://deals.example/d/abc" }).split("\n")[0];
    const transcript = `[${at(20)}] US sms: ${sent}\n[${at(2)}] THEM sms: what's the ARV?`;
    assert.deepEqual(await handLines({ store: fakeStore([]), locationId: "LOC", contactId: "c1", transcript, minutes: 120 }), [], sent);
  }
});

// Matt, 2026-11-24: the cold ladder's last text says "do you ever work with
// buyers who fix houses up? If not, happy to take you off my list." A plain
// "no" to it is them taking that offer, and gets the same silence and tags as
// STOP. The same "No" to any other text is a conversation for the model.
const LAST_WORD_SENT = { ...openDraft(), id: "lw", status: "sent", sentAt: new Date(Date.now() - 86400000).toISOString(),
  reply: "Hey Sam, sorry for all the texts. Do you ever work with buyers who fix houses up? If not, happy to take you off my list.",
  sentText: "Hey Sam, sorry for all the texts. Do you ever work with buyers who fix houses up? If not, happy to take you off my list.",
  outbound: { kind: "outreach_nudge", lastWord: true } };
test("an agent who says no to 'should I take you off my list' is taken off, with no reply and no model call", async () => {
  _resetJobs();
  const { client, tags } = ghlStubFor(["agent"]);
  const store = fakeStore([LAST_WORD_SENT]);
  let called = false;
  const { job } = await startReply({ client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: "Nope, thanks",
    deps: { draft: async () => { called = true; return DRAFT; } } });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(called, false);
  assert.equal(job.intent, "opt_out");
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.reply, "");
  assert.ok(tags.some(([m, t]) => m === "POST" && t.includes("dnc")));
  // Recorded as theirs (2026-12-11): still an opt-out everywhere, but the
  // lane breaker doesn't read it as a carrier STOP.
  const ev = await store.listContactEvents("LOC", "c1", { types: ["unsubscribed"], limit: 5 });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].data.via, "last_word_no");
  assert.ok(await optedOutFor({ store, locationId: "LOC", contactId: "c1" }), "the machine starts nothing more for them");
});

test("an agent who says no to any other text of ours isn't taken off for it", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore([{ ...LAST_WORD_SENT, reply: "Does it need much work?", sentText: "Does it need much work?", outbound: { kind: "outreach_open" } }]);
  let called = false;
  const { job } = await startReply({ client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message: "No",
    deps: { draft: async () => { called = true; return { ...DRAFT, intent: "small_talk", reply: "" }; } } });
  await settle();
  assert.equal(called, true, "the model reads it");
  assert.notEqual(job.intent, "opt_out");
});

// 2026-12-05 audit: agents who told us we had the wrong person were drafted
// small talk (one draft answered about a house), and stayed in the
// machine's follow-up and check-in pool. "Wrong number" already got silence,
// the opt-out tags and the opt-out record; "wrong person" gets the same.
import { optedOutFor } from "./opt-out.js";
const wrongPersonRun = async (message) => {
  _resetJobs();
  const { client, tags } = ghlStubFor(["agent"]);
  const store = fakeStore();
  let called = false;
  const { job } = await startReply({ client, locationId: "LOC", saved: STARTER_SAVED, store, contactId: "c1", message,
    deps: { draft: async () => { called = true; return { ...DRAFT, intent: "small_talk", reply: "Sounds good, thanks." }; } } });
  for (let i = 0; i < 40 && job.status === "running"; i++) await settle();
  assert.equal(job.status, "done", job.error);
  return { job, store, tags, called };
};
test("an agent who says we have the wrong person gets no reply and no more check-ins", async () => {
  for (const message of ["Wrong person, sorry", "Wrong Matt", "Sorry wrong person", "I think you have the wrong person", "You've got the wrong guy"]) {
    const { job, store, tags, called } = await wrongPersonRun(message);
    assert.equal(called, false, `${message}: no model call`);
    assert.equal(job.intent, "opt_out", message);
    assert.equal((await store.getReplyDraft(job.draftId)).reply, "", `${message}: nothing drafted to send`);
    assert.ok(tags.some(([m, t]) => m === "POST" && t.includes("dnc")), `${message}: the opt-out tags, as for a wrong number`);
    assert.ok(await optedOutFor({ store, locationId: "LOC", contactId: "c1" }), `${message}: the machine starts nothing more for them`);
  }
  const { client } = ghlStubFor(["agent"]);
  const preview = await previewConversation({ client, locationId: "LOC", saved: STARTER_SAVED, store: fakeStore(), contactId: "c1", message: "Wrong person, sorry",
    deps: { draft: async () => ({ ...DRAFT, intent: "small_talk" }) } });
  assert.equal(preview.optOut, true, "the try-it panel reads it the same way");
});

test("'not the wrong person', a question, or their own text sent to the wrong person is read by the model as any reply", async () => {
  for (const message of ["Not the wrong person, I just need a day to look", "Oops, I sent that photo to the wrong person", "Do you have the wrong person?",
    "Wrong guy for that one, call Jim"]) {
    const { job, called } = await wrongPersonRun(message);
    assert.equal(called, true, `${message}: the model reads it`);
    assert.notEqual(job.intent, "opt_out", message);
  }
});

// Review, 2026-12-05: "wrong person" with more after it is often a referral
// or a wrong listing from a working agent. Not silenced and not tagged: the
// model drafts it and it waits for Matt with the Opt out button, the way
// "Stop, not interested" does.
test("an agent who says we have the wrong person for that one and points us elsewhere gets a draft held for Matt, not silence", async () => {
  for (const message of ["Haha you have the wrong guy for that one but I can help", "Wrong person to ask, my partner Jim handles that one",
    "You have the wrong person for 123 Main, that's my colleague's listing", "Wrong person, it's my partner's listing", "Wrong guy for that one, call Jim"]) {
    const { job, store, tags, called } = await wrongPersonRun(message);
    assert.equal(called, true, `${message}: the model reads it`);
    assert.notEqual(job.intent, "opt_out", message);
    assert.ok(!tags.some(([m, t]) => m === "POST" && t.includes("dnc")), `${message}: no opt-out tags`);
    assert.equal((await store.listContactEvents("LOC", "c1", { types: ["unsubscribed"] })).length, 0, `${message}: no opt-out record`);
    const d = await store.getReplyDraft(job.draftId);
    assert.equal(d.optOutMaybe, true, `${message}: held for Matt with the Opt out button`);
    assert.equal(d.needsHuman, true, message);
  }
  const { job, store } = await wrongPersonRun("Not the wrong person, I just need a day to look");
  assert.notEqual((await store.getReplyDraft(job.draftId)).optOutMaybe, true, "'not the wrong person' is not held as a maybe");
});

/* ---------- the fixed rules reach the model (the 2026-12-10 audit, BOT-1) ---------- */

// The fixed agent rules (goal, buy box, paper, clarify, honesty, promises)
// rode in the user turn behind the saved playbook, and the user turn cuts that
// block at 4,000 characters. The live playbook is 3,498, so 6,577 of the
// 10,577 characters never reached the model: "any price range" and "I'll get
// you proof of funds … today" went out with no rule against them in front of
// the model. These read what draftReply actually sends (promptFor).
import { promptFor } from "./reply-agent.js";
import { PROMISE_RULE as PROMISE_RULE_FIXED, AGENT_GOAL_RULE as GOAL_RULE_FIXED, AGENT_PAPER_RULE as PAPER_RULE_FIXED,
  CLARIFY_RULE as CLARIFY_RULE_FIXED, AGENT_HONESTY_RULE as HONESTY_RULE_FIXED, buyBoxRule as buyBoxRuleOf } from "./shared/conversation-ai.js";
import { agentFocusRule as focusRuleOf } from "./shared/asset-type.js";

const LONG_PLAYBOOK = ("PRICING: when they ask what we can do, give the number from the book as a rough figure and ask whether it works for the seller. " +
  "Keep it short and plain, one question at a time, and never argue the math. ").repeat(30).slice(0, 3990).trim();
const longPlaybookSaved = (over = {}) => ({
  ...STARTER_SAVED,
  outreachAutopilot: { counties: ["King, WA", "Deschutes, OR"] },
  conversationAi: { ...STARTER_SAVED.conversationAi, parties: { ...STARTER_RAW.parties, agent: { ...STARTER_RAW.parties.agent, instructions: LONG_PLAYBOOK } } },
  ...over,
});
async function promptOfAReply({ saved, tags = ["agent"], message = "Any update on a number for 12 Elm?", store = fakeStore() } = {}) {
  _resetJobs();
  const { client } = ghlStubFor(tags);
  let seen;
  const { job } = await startReply({
    client, locationId: "LOC", saved, store, contactId: "c1", message,
    deps: { draft: async (args) => { seen = args; return DRAFT; } },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  return { seen, ...promptFor(seen) };
}

test("the promise rule reaches the model when the saved playbook is long", async () => {
  const { system, user } = await promptOfAReply({ saved: longPlaybookSaved() });
  const reaches = (rule) => system.includes(rule) || user.includes(rule);
  assert.ok(reaches(PROMISE_RULE_FIXED), "PROMISES reaches the model whole");
  assert.ok(reaches(GOAL_RULE_FIXED), "THE GOAL, IN ORDER reaches the model whole");
  assert.ok(reaches(buyBoxRuleOf(longPlaybookSaved())), "WHAT WE BUY reaches the model whole");
  assert.ok(reaches(PAPER_RULE_FIXED), "OUR PAPER reaches the model whole");
  assert.ok(reaches(CLARIFY_RULE_FIXED), "TALKING PAST EACH OTHER reaches the model whole");
  assert.ok(reaches(HONESTY_RULE_FIXED), "WHAT YOU CAN'T DO reaches the model whole");
  assert.ok(reaches(focusRuleOf(undefined)), "WHAT WE BUY RIGHT NOW reaches the model whole");
  assert.ok(user.includes(LONG_PLAYBOOK), "and Matt's saved notes still reach it whole");
});

test("the fixed agent rules are in the system message, and Matt's saved notes ride in the user turn under a heading that says the system message wins", async () => {
  const { system, user, seen } = await promptOfAReply({ saved: longPlaybookSaved() });
  for (const rule of [GOAL_RULE_FIXED, PAPER_RULE_FIXED, CLARIFY_RULE_FIXED, HONESTY_RULE_FIXED, PROMISE_RULE_FIXED]) {
    assert.ok(system.includes(rule), rule.slice(0, 40));
    assert.equal(user.includes(rule), false, `${rule.slice(0, 40)} is said once, in the system message`);
  }
  assert.match(system, /WHAT WE BUY: single-family houses that need work, under about a million, in King County in Washington and around Bend \(Deschutes County\) in Oregon\./);
  assert.ok(system.indexOf("PROMISES:") > system.indexOf("COMMITMENTS:"), "after the commitments");
  assert.match(user, /MATT'S SAVED NOTES \(follow them; where one disagrees with a rule in the system message, the system message wins\):\nPRICING:/);
  assert.doesNotMatch(user, /OPERATOR'S STANDING INSTRUCTIONS/);
  assert.equal(seen.instructions, LONG_PLAYBOOK, "the drafter is handed Matt's notes, nothing appended to them");
  // The same system message for every agent at this location, so it caches.
  const other = await promptOfAReply({ saved: longPlaybookSaved(), message: "What's your buy box?" });
  assert.equal(other.system, system);
});

test("an owner on a lot gets the paper, clarify, honesty and promise rules in the system message, and never the agent goal or the buy box", async () => {
  const saved = longPlaybookSaved({ lotFinder: { bot: "draft", ownerPlaybook: "Matt's owner words." } });
  const { system, user } = await promptOfAReply({ saved, tags: ["lot-owner"], message: "What would you pay for the lot?" });
  for (const rule of [PAPER_RULE_FIXED, CLARIFY_RULE_FIXED, HONESTY_RULE_FIXED, PROMISE_RULE_FIXED]) assert.ok(system.includes(rule), rule.slice(0, 40));
  assert.equal(system.includes(GOAL_RULE_FIXED), false);
  assert.doesNotMatch(system + user, /WHAT WE BUY/);
  assert.match(user, /MATT'S SAVED NOTES[^\n]*\nMatt's owner words\./);
});

test("a buyer gets the clarify rule in the system message, and the investor playbook as Matt's notes", async () => {
  const { system, user, seen } = await promptOfAReply({ saved: longPlaybookSaved(), tags: ["investor"], message: "what's the price on 54th?" });
  assert.ok(system.includes(CLARIFY_RULE_FIXED));
  assert.equal(user.includes(CLARIFY_RULE_FIXED), false);
  assert.equal(system.includes(PROMISE_RULE_FIXED), false, "the agent rules stay with agents");
  assert.equal(seen.instructions, STARTER_RAW.parties.investor.instructions);
});

// D1 (the 2026-12-05 eval): with the focus rule reaching the model, "land —
// don't promise numbers on it: say kindly that we're only buying single-family
// houses" would have the bot turn lots away, and lane-holds.js holds every
// such reply for Matt (land is his to look at; asset-type.js sends land to
// the builders). So land comes off that list and the model is told what the
// gate already enforces.
test("an agent with land or a lot is never turned away: the bot asks the lot size and what the seller wants", async () => {
  const { system, user } = await promptOfAReply({ saved: longPlaybookSaved(), message: "I have a vacant lot in Kent, interested?" });
  const focus = focusRuleOf(undefined);
  assert.ok(user.includes(focus));
  assert.doesNotMatch(focus, /multi-family, land/);
  assert.match(system, /We also look at lots, land and teardowns\. Never turn one away: ask the lot size and what the seller wants, and set needsHuman\./);
  assert.doesNotMatch(system, /Never say we take anything else/);
  assert.match(system, /rural houses on 2\+ acres are usually out/);
});

/* ---------- no scripted stalls (the 2026-12-10 audit, BOT-3) ---------- */

// "Working through the numbers on it myself", "still working through comps…
// as soon as it's ready": the code told the bot to say it was working on a
// number nobody was working on. 240 of 406 stall texts were followed by no
// number and no pass in 7 days. The honest state is that there is no number
// yet; the useful question is what the seller would take.
import { MATT_PRICES_LINE as MATT_PRICES_LINE_NOW } from "./conversation-context.js";

test("a house with no number yet never tells the bot to say it's looking at it or running the numbers", async () => {
  assert.doesNotMatch(MATT_PRICES_LINE_NOW, /Say you'll take a look/);
  assert.match(MATT_PRICES_LINE_NOW, /Don't say what you'll do with it\. Ask what the seller would take and how soon they need to move\./);
  const { buildUserContext: userOf } = await import("./conversation-prompt.js");
  const u = userOf({ party: "agent", contact: { name: "Sam" }, signer: "Matt", message: "any update?", underwriting: ["12 Elm St"] });
  assert.doesNotMatch(u, /you may say you're working on it/);
  assert.match(u, /never a figure or a time for it, and don't say you're working on it\./);
});

/* ---------- paper waits for Matt (the 2026-12-10 audit, BOT-5) ---------- */

// "I'll get you proof of funds, lender contact, and answers on the rest of
// these today" went out labelled a question; "Got the disclosures, thanks.
// I'll pull up the offer and get it signed today" as other; "pulling it up
// now to review before signing" as a status check. proof_of_funds is a
// person's call, but only when the model files it that way. Paper is read
// from the words, whatever the label.
test("an agent's proof-of-funds ask labelled a question waits for Matt", () => {
  const g = gate({ intent: "question", reply: "I'll get you proof of funds and the lender contact today." },
    { inboundMessage: "Can you send proof of funds and your lender's contact?" });
  assert.equal(g.ok, false);
  assert.match(g.flags.join(";"), /proof of funds/);
  assert.equal(g.locked, null, "not the intent lock a guard may open");
});

test("a reply that says it will sign today waits for Matt, even as a status check", () => {
  for (const [intent, reply, inbound] of [
    ["status_check", "Pulling it up now to review before signing. Will get back to you shortly.", "Sent you the counter to sign"],
    ["question", "Got the disclosures, thanks. I'll pull up the offer and get it signed today.", "Here are the disclosures"],
    ["status_check", "Sounds good, send over the addendum.", "I'll draft an addendum for the inspection days"],
    ["question", "Yes, we can do that on the PSA.", "Can you do 7 days on the PSA?"],
    ["question", "What's the seller hoping to get on it?", "Seller wants us to sign a buyer agency agreement first"],
  ]) {
    const g = gate({ intent, reply }, { inboundMessage: inbound });
    assert.equal(g.ok, false, reply);
    assert.ok(g.flags.some((f) => /^paper is yours/.test(f)), `${reply}: ${g.flags.join(";")}`);
  }
});

test("our ask for them to write it up on NWMLS forms for us to sign is not held as paper", () => {
  const g = gate({ intent: "question", reply: "Would you be open to representing us and writing it up on NWMLS forms at 410 for us to sign?" },
    { inboundMessage: "410 might work for them" });
  assert.equal(g.flags.some((f) => /^paper is yours/.test(f)), false, g.flags.join(";"));
  const plain = gate({ intent: "status_check", reply: "Any word from the seller on 12 Elm?" }, { inboundMessage: "It's under contract with someone else, sorry" });
  assert.equal(plain.flags.some((f) => /^paper is yours/.test(f)), false, "under contract is the house's status, not paper");
});

test("a reply held for paper is never written again into one that sends", async () => {
  const { redraftOnGate } = await import("./reply-agent.js");
  const draft = { ...DRAFT, intent: "question", reply: "I'll get you proof of funds today." };
  const gateFor = (d) => evaluateReplyGates({ draft: d, allowedAmounts: [410000], inboundMessage: "Do you have proof of funds?" });
  let asked = false;
  const r = await redraftOnGate({ draft, gate: gateFor(draft), gateFor, redraft: async () => { asked = true; return { reply: "Sure thing." }; } });
  assert.equal(asked, false, "no second call");
  assert.equal(r.gate.ok, false);
  assert.equal(r.draft.reply, draft.reply);
});

/* ---------- the write-up ask waits for the write-up step (the 2026-12-10 replay) ---------- */

// pr03: "They are open to back up offers", no number of ours on the house, and
// the draft asked them to write a backup on NWMLS forms "for us to sign" and
// represent us. Nothing held it: no number, so the write-up gate had nothing
// to check, and the paper gate took "for us to sign" out of our reply.
test("a reply that asks them to write a backup up for us to sign, when they only said the seller takes backups, waits for Matt", () => {
  const reply = "Good to hear. We're not agents and don't have one on this, so if we go backup, would you write it up on NWMLS forms for us to sign? Happy to have you represent us.";
  const g = gate({ intent: "deal_available", confidence: "high", needsHuman: false, reply }, { inboundMessage: "They are open to back up offers", allowedAmounts: [] });
  assert.equal(g.ok, false);
  assert.ok(g.flags.some((f) => /^paper is yours to answer: .*the draft asks them to write it up for us to sign/.test(f)), g.flags.join(" · "));
});

test("the write-up ask at an approved number of ours, or once they're warm on it, is not held as paper", () => {
  const reply = "Great, could you write it up on NWMLS forms at 410 for us to sign?";
  const approved = gate({ intent: "question", reply }, { inboundMessage: "ok", ourAmount: 410000, writeUpOk: true });
  assert.equal(approved.flags.some((f) => /^paper is yours/.test(f)), false, approved.flags.join(" · "));
  const unapproved = gate({ intent: "question", reply }, { inboundMessage: "ok", ourAmount: 410000, writeUpOk: false });
  assert.ok(unapproved.flags.some((f) => /haven't approved/.test(f)), "the write-up gate still holds an unapproved number");
  const hot = gate({ intent: "hot_push", reply }, { inboundMessage: "", ourAmount: 410000, writeUpOk: true });
  assert.equal(hot.flags.some((f) => /^paper is yours/.test(f)), false, hot.flags.join(" · "));
});

/* ---------- nobody is working on it (the 2026-12-10 replay, round 2) ---------- */

// st04: the seller's counter sat unanswered, and "I have the seller's counter
// and terms and I'm working through them on my side" would have gone out.
// Nobody was working on it. Held the way "running numbers" is, on a priced
// house too, and written once more without the claim when it can be.
test("a reply that says it's working through a counter nobody is working on doesn't go out", () => {
  const reply = "Yes, still interested. Sorry for the slow reply. I have the seller's counter and terms and I'm working through them on my side. Call me whenever, or text here.";
  const g = gate({ intent: "status_check", reply }, { inboundMessage: "Let me know if you are still interested", ourAmount: 410000 });
  assert.equal(g.ok, false);
  assert.ok(g.flags.some((f) => /nobody is working on it/.test(f)), g.flags.join(" · "));
  assert.equal(g.locked, null, "not the intent lock a guard may open");
  const plain = gate({ intent: "status_check", reply: "Still very interested. I have his counter in front of me, the net and the terms both. Call me whenever, or text here." },
    { inboundMessage: "Let me know if you are still interested", ourAmount: 410000 });
  assert.equal(plain.flags.some((f) => /nobody is working on it/.test(f)), false, plain.flags.join(" · "));
});

test("a reply caught saying it's working on it is written once more, and the clean rewrite is the one that goes", async () => {
  const { redraftOnGate } = await import("./reply-agent.js");
  const draft = { ...DRAFT, intent: "status_check", reply: "Still interested, I have the counter and I'm working through it on my side." };
  const gateFor = (d) => evaluateReplyGates({ draft: d, allowedAmounts: [410000], inboundMessage: "Let me know if you are still interested" });
  let fixes = null;
  const r = await redraftOnGate({ draft, gate: gateFor(draft), gateFor,
    redraft: async (fix) => { fixes = fix; return { reply: "Still interested, and I have his counter. What's driving the shorter inspection window for him?" }; } });
  assert.ok(fixes?.some((f) => /nobody is working on it/.test(f)), String(fixes));
  assert.equal(r.gate.ok, true, (r.gate.flags || []).join(" · "));
  assert.match(r.draft.reply, /What's driving/);
});

/* ---------- their paper holds the reply, whatever it says (the 2026-12-10 replay, round 3) ---------- */

// pa07: "Those docs expire today !" and three fresh drafts ("On it now …",
// "Looking at them now so they don't lapse", "I'm on them today") went past
// every gate: none said sign, review or docs. The hold now keys on their text.
test("documents due today hold the reply, however the bot words it", () => {
  for (const reply of ["On it now, I'll get them back to you before they expire.", "Looking at them now so they don't lapse.", "I'm on them today."]) {
    const g = gate({ intent: "status_check", reply }, { inboundMessage: "Those docs expire today!" });
    assert.equal(g.ok, false, reply);
    assert.ok(g.flags.some((f) => /^paper is yours to answer: their text is about documents/.test(f)), `${reply}: ${g.flags.join(" · ")}`);
    assert.equal(g.locked, null, "not the intent lock a guard may open");
  }
  const status = gate({ intent: "status_check", reply: "Got it. Have anything else that needs work?" }, { inboundMessage: "It's already under contract" });
  assert.equal(status.flags.some((f) => /^paper is yours/.test(f)), false, "under contract is the house's status, not paper");
});

test("a 'thanks' after their docs text still waits for Matt: the texts since our last one are read", async () => {
  const { d } = await replyTo("Thanks", {
    intent: "status_check", reply: "On it now, you'll have them back before they expire.",
    lines: [["outbound", OPENER], ["inbound", "Those docs expire today!"], ["inbound", "Thanks"]],
  });
  assert.equal(d.autoSendable, false);
  assert.ok((d.flags || []).some((f) => /^paper is yours to answer: their text is about documents/.test(f)), JSON.stringify(d.flags));
});

/* ---------- which prompt wrote it (audit 2026-12-10, BOT-9) ---------- */

import { draftReply } from "./reply-agent.js";
import { promptVersionOf } from "./shared/reply-outcomes.js";

// Every draft was stamped promptVersion 3 whatever prompt wrote it, so what
// happened after a prompt change could not be told from what happened before.
test("a draft says which prompt wrote it, so a prompt change can be measured — every draft said 3", async () => {
  const response = { stop_reason: "end_turn", model: "claude-sonnet-5", usage: { input_tokens: 10, output_tokens: 10 },
    content: [{ type: "text", text: JSON.stringify({ intent: "question", confidence: "high", reply: "Still here, yes.", summary: "asks if we are still interested", propertyAddress: "", counterAmount: 0, needsHuman: false, humanReason: "" }) }] };
  const run = async (config) => {
    let params;
    const d = await draftReply({ message: "still interested?", aiApiKey: "k", config, batch: { enqueue: async (p) => { params = p; return response; } } });
    return { d, system: params.system[0].text };
  };
  const plain = normalizeConversationAi(null);
  const a = await run(plain);
  assert.equal(a.d.promptVersion, promptVersionOf(a.system, { channel: "sms" }));
  assert.equal(a.d.promptVersion, promptVersionOf(buildSystemPrompt({ config: plain, party: "agent", channel: "sms" }), { channel: "sms" }));
  assert.match(a.d.promptVersion, /^p[0-9a-z]+\/sms$/);
  const again = await run(plain);
  assert.equal(again.d.promptVersion, a.d.promptVersion, "the same prompt, the same version");
  const edited = await run(normalizeConversationAi({ persona: { voice: "Short and plain." } }));
  assert.notEqual(edited.d.promptVersion, a.d.promptVersion, "a changed prompt is a new version");

  // And it is what the saved draft carries.
  _resetJobs();
  const { client } = ghlStub();
  const store = fakeStore();
  store.listOffers = async () => OFFERS;
  const { job } = await startReply({ client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "still interested in 12 Elm?", channel: "sms",
    deps: { draft: async () => ({ ...DRAFT, promptVersion: a.d.promptVersion }) } });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal((await store.getReplyDraft(job.draftId)).promptVersion, a.d.promptVersion);
});

// Review, 2026-12-10: only the system prompt was fingerprinted, and most of
// the rules (the goal, the buy box, honesty, promises, the owner and builder
// playbooks, Matt's own instructions) ride in the user message, so a change
// to one of them kept the old version.
test("a change to a rule in the user message is a new prompt version, and a contact's own lines are not", async () => {
  const response = { stop_reason: "end_turn", model: "claude-sonnet-5", usage: { input_tokens: 10, output_tokens: 10 },
    content: [{ type: "text", text: JSON.stringify({ intent: "question", confidence: "high", reply: "Still here, yes.", summary: "asks if we are still interested", propertyAddress: "", counterAmount: 0, needsHuman: false, humanReason: "" }) }] };
  const run = async (args) => (await draftReply({ message: "still interested?", aiApiKey: "k", config: normalizeConversationAi(null), batch: { enqueue: async () => response }, ...args })).promptVersion;
  const ruleA = await run({ instructions: "WHAT WE BUY RIGHT NOW: single-family houses only." });
  const ruleB = await run({ instructions: "WHAT WE BUY RIGHT NOW: single-family and multi-family houses only." });
  assert.notEqual(ruleA, ruleB, "a changed rule block is a new version");
  const perContact = await run({ instructions: "WHAT WE BUY RIGHT NOW: single-family houses only. EXCEPT: we chose to price 12 Elm St anyway.",
    instructionsStatic: "WHAT WE BUY RIGHT NOW: single-family houses only." });
  assert.equal(perContact, ruleA, "the houses we priced anyway for one contact are not a new prompt");
  assert.match(await run({ instructions: "x", channel: "email" }), /^p[0-9a-z]+\/email$/, "an email's prompt says it is the email's");
  assert.match(await run({ instructions: "x", context: { text: "", lane: "owner" } }), /^p[0-9a-z]+\/sms\/owner$/, "the owner lane says so");
});

// A context's rules, without the one contact's houses, are what a draft's
// prompt version is made from.
test("the reply job hands the drafter the rules without the contact's own houses", async () => {
  _resetJobs();
  const { client } = ghlStub();
  const store = fakeStore();
  store.listOffers = async () => OFFERS;
  let args = null;
  const { job } = await startReply({ client, locationId: "LOC", saved: SAVED, store, contactId: "c1", message: "still interested in 12 Elm?", channel: "sms",
    deps: { draft: async (a) => { args = a; return { ...DRAFT }; } } });
  await settle();
  assert.equal(job.status, "done", job.error);
  assert.equal(typeof args.instructionsStatic, "string");
  assert.match(args.instructionsStatic, /WHAT WE BUY RIGHT NOW/);
  assert.doesNotMatch(args.instructionsStatic, /we chose to price/);
});

// The desk-first reply is the code's fixed words in place of the model's, so
// the model's prompt version on it would credit the prompt with them.
test("a fixed reply the code wrote in place of the model's does not carry the model's prompt version", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = fakeStore();
  const { job } = await startReply({
    client, locationId: "LOC", saved: { ...STARTER_SAVED, autoUnderwriteMode: "draft" }, store, contactId: "c1", sendsEnabled: true,
    message: "Feel free to make an appointment to see it.",
    deps: {
      draft: async () => ({ ...DRAFT, intent: "scheduling", confidence: "high", needsHuman: true, propertyAddress: "450 Overlake Dr E, Medina, WA 98039",
        reply: "Thanks, what work does it need?", promptVersion: "pabc123/sms" }),
      startUnderwrite: async () => ({ job: { id: "uw-11" } }),
    },
  });
  await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.deskFirst, "unpriced");
  assert.equal(d.promptVersion, 3, "a fixed text no prompt wrote");
});

/* ---------- our word (the 2026-12-12 audit) ---------- */

// Read off what the bot sent by itself in two days. Every name, street and
// word here is invented; the shapes are the audit's.

test("the bot never tells an agent to secure a house for us: it waits for Matt and is not written again", async () => {
  const { d, calls } = await claimRun([
    { ...DRAFT, intent: "deal_available", propertyAddress: "", reply: "Yes please, lock it up for us with an inspection period." },
    { ...DRAFT, reply: "What's the address?" },
  ], { offers: [], message: "I can get us in early, want me to lock it up?" });
  assert.equal(calls.length, 1, "a rewrite would hide the ask from Matt");
  assert.equal(d.status, "draft");
  assert.match(d.flags.join(" · "), /commits us to the house .* yours to say/);
});

test("the bot never says it will call a company for the seller", async () => {
  const { d, calls } = await claimRun([{ ...DRAFT, reply: "Sorry to hear that. I'll call Acme Alarm this afternoon and have the service cancelled." }],
    { offers: OFFERS, message: "The seller needs you to cancel the alarm service" });
  assert.equal(calls.length, 1);
  assert.equal(d.status, "draft");
  assert.match(d.flags.join(" · "), /takes on a job .* yours to do/);
});

test("an agent with a house and no address is asked for the address, and no number is promised", async () => {
  const { d, calls } = await claimRun([
    { ...DRAFT, intent: "deal_available", propertyAddress: "Alder Lake", reply: "Early next week is tight. Let me push to get our number finished ahead of your listing date." },
    { ...DRAFT, intent: "deal_available", propertyAddress: "Alder Lake", reply: "Early next week is tight. What's the full address on the lake place?" },
  ], { offers: OFFERS, message: "I have my own lake house going on the market early next week" });
  assert.equal(calls.length, 2, "one redraft");
  assert.match(calls[1].fix.join(" · "), /ask for the full address/);
  assert.equal(d.reply, "Early next week is tight. What's the full address on the lake place?");
  assert.deepEqual(d.flags, []);
});

test("a question they just answered is written again without it", async () => {
  const { d, calls } = await claimRun([
    { ...DRAFT, reply: "What's the seller hoping to get on 12 Elm?" },
    { ...DRAFT, reply: "Is there any room under that for a quick close on 12 Elm?" },
  ], { offers: OFFERS, message: "He'd take 430k on Elm" });
  assert.equal(calls.length, 2, "one redraft");
  assert.match(calls[1].fix.join(" · "), /already told us/);
  assert.equal(d.reply, "Is there any room under that for a quick close on 12 Elm?");
});

test("an owner on a lot is never read against the agent's thread checks: the luxury lane keeps its own script", async () => {
  const { threadGateFor } = await import("./reply-agent.js");
  const args = { party: "agent", transcript: "[2026-12-12 17:50] THEM sms: I have a house there", message: "I have a house there" };
  assert.equal(threadGateFor({ ...args, lane: "owner" }), null);
  assert.equal(threadGateFor({ ...args, isCall: true }), null);
  assert.equal(threadGateFor({ ...args, party: "investor" }), null);
  assert.equal(threadGateFor(args).inbound, "I have a house there");
});

test("a Grade B repair gap is a first pass by SMS, never a confident commitment", async () => {
  const {outboundDescriptor} = await import("./reply-agent.js");
  const {outboundOpening} = await import("./conversation-prompt.js");
  const offer = {address:"1 Main St",cashAmount:310000,autoUnderwrite:{passed:true}, pricing:{live:true,grade:"B",misses:["rehab"]}};
  const out = outboundDescriptor({kind:"realm_check",offer,saved:{},dossier:{have:{}}});
  assert.equal(out.confident,false);
  assert.equal(out.uncertainRepairs,true);
  assert.match(outboundOpening(out), /preliminary number|first pass/i);
  const known = outboundDescriptor({kind:"realm_check",offer,saved:{},dossier:{have:{workNeeded:{value:"roof"}}}});
  assert.equal(known.uncertainRepairs,undefined);
});

test("would consider our number never tags a seller accepted or queues paper",async()=>{
  _resetJobs();
  const {client}=ghlStubFor(["agent"]);
  const store=negotiationStore(NEGOTIATION_OFFER);
  const agreed=[];
  const {job}=await startReply({client,locationId:"LOC",saved:STARTER_SAVED,store,contactId:"c1",sendsEnabled:true,
    message:"If you came in at $300 the owners would consider it",
    deps:{draft:yesDraft(),markOfferAgreed:async args=>{agreed.push(args);return {ok:true}}}});
  await settle();
  assert.equal(job.status,"done",job.error);
  const d=await store.getReplyDraft(job.draftId);
  assert.equal(d.conditionalPrice,true);
  assert.equal(d.status,"draft");
  assert.equal(d.intent,"other");
  assert.equal(d.reply,"");
  assert.equal(agreed.length,0);
  assert.ok(!d.actions.some(a=>a.tags?.includes("seller-accepted")||a.type==="send_offer_docs"));
});

/* ---------- holds Matt released (2026-12-30, conversationAi.release) ---------- */

// "the conversational ai should just send these and i dont want to have to think about it".
// 27 held replies on 12-30 were held by the wording check alone, and 6 by the bot's own no to a
// house. Each release is its own switch, off until he turns it on.
import { letHeldKindsGo, personsCall as personsCallLine } from "./reply-agent.js";
import { OWNER_LEGAL_HOLD, ownerLegalWords } from "./shared/lot-finder.js";
const withRelease = (release, over = {}) => ({ ...STARTER_SAVED, ...over, conversationAi: { ...STARTER_SAVED.conversationAi, release } });
const STOCK = "Happy to take a look. What's the address?";

test("the release switches ship off, and only a saved true turns one on", () => {
  assert.deepEqual(normalizeAi({}).release, { wording: false, turnDowns: false });
  assert.deepEqual(normalizeAi({ release: { wording: true } }).release, { wording: true, turnDowns: false });
  assert.deepEqual(normalizeAi({ release: { wording: "yes", turnDowns: 2, owners: true } }).release, { wording: false, turnDowns: false });
});

test("a reply the wording check caught waited for Matt; with the switch on it is rewritten once, then goes", async () => {
  const run = async (saved, rewrite) => {
    _resetJobs();
    const { client } = ghlStubFor(["agent"]);
    const store = fakeStore();
    const fixes = [];
    const { job } = await startReply({ client, locationId: "LOC", saved, store, contactId: "c1", sendsEnabled: true, message: "I might have one for you in Kent",
      deps: { draft: async ({ fix } = {}) => { if (fix) fixes.push(fix); return { ...DRAFT, intent: "question", propertyAddress: "", reply: fix ? rewrite : STOCK }; } } });
    await settle(); await settle();
    assert.equal(job.status, "done", job.error);
    return { d: await store.getReplyDraft(job.draftId), fixes };
  };
  const held = await run(STARTER_SAVED, STOCK);
  assert.notEqual(held.d.status, "scheduled");
  assert.match(held.d.flags.join(" | "), /reads like a machine/);

  const went = await run(withRelease({ wording: true }), STOCK);
  assert.equal(went.d.status, "scheduled", went.d.autoSend?.reason);
  assert.equal(went.fixes.length, 1, "one rewrite, no more");
  assert.match(went.d.letGo.join(" | "), /reads like a machine/, "what it would have been held for stays on the row");
  assert.deepEqual(went.d.flags, []);

  const clean = await run(withRelease({ wording: true }), "Sure, what's the address?");
  assert.deepEqual([clean.d.status, clean.d.reply, clean.d.letGo], ["scheduled", "Sure, what's the address?", undefined], "a clean rewrite is the one that goes");
});

test("the wording switch lets nothing else through: a made-up number, a blank, our own text again, a person's call", () => {
  const voice = "reads like a machine: happy to";
  const number = "the draft names $500,000, which is not in the offer book";
  const on = { wording: true, turnDowns: true };
  const g = (flags, locked = null) => ({ ok: false, flags, locked, clean: flags.filter((f) => f !== locked).length === 0, overOffer: [] });
  const both = letHeldKindsGo(g([voice, number]), on);
  assert.deepEqual([both.ok, both.flags, both.letGo], [false, [number], [voice]]);
  for (const kept of ["reads like a machine: a blank nobody filled", "reads like a machine: repeats us: the same text we already sent them", "reads like a machine: happy to, a blank nobody filled"]) {
    const same = g([kept]);
    assert.equal(letHeldKindsGo(same, on), same, kept);
  }
  const lock = personsCallLine("counter");
  const counter = letHeldKindsGo(g([lock, voice], lock), on);
  assert.deepEqual([counter.ok, counter.clean, counter.locked, counter.flags], [false, true, lock, [lock]], "a counter is still a person's call");
  const off = g([voice]);
  assert.equal(letHeldKindsGo(off, { wording: false, turnDowns: false }), off);
  assert.equal(letHeldKindsGo(off, null), off);
  assert.equal(letHeldKindsGo(g([LANE_HOLD_FLAG]), { wording: true }).ok, false, "each switch opens only its own kind");
  assert.equal(letHeldKindsGo(g([LANE_HOLD_FLAG]), { turnDowns: true }).ok, true);
});

test("with the turn-downs switch on the bot's no to a lot, and its brush-off of a house, go by themselves", async () => {
  const run = async (message, draft, release = { turnDowns: true }) => {
    _resetJobs();
    const { client } = ghlStubFor(["agent"]);
    const store = fakeStore();
    const started = [];
    const { job } = await startReply({ client, locationId: "LOC", saved: withRelease(release), store, contactId: "c1", sendsEnabled: true, message,
      deps: { draft: async () => draft, startUnderwrite: async (x) => { started.push(x); return { job: { id: "uw1", dryRun: true } }; }, retireUnsentOffers: async () => ({ retired: 0 }) } });
    await settle(); await settle();
    assert.equal(job.status, "done", job.error);
    return { ...(await store.getReplyDraft(job.draftId)), started };
  };
  const lot = await run("I have a buildable lot on 14 Hazel Way in Bellevue, owner wants a quiet sale. Interested?",
    { ...DRAFT, intent: "new_property", propertyAddress: "14 Hazel Way, Bellevue, WA 98004", reply: "Appreciate you thinking of me. That's outside our lane, we're not land development. Got anything that needs work?" });
  assert.equal(lot.status, "scheduled", lot.autoSend?.reason);
  assert.deepEqual(lot.letGo, [LANE_HOLD_FLAG]);
  assert.equal(lot.intent, "investor_open", "the bot's no is our pass: the house files as passed, not as a new property");
  assert.deepEqual(lot.started.map((x) => Boolean(x.logOnly)), [true], "nothing is priced behind a reply that said no; the lot still gets its row for you to look at");
  // "Keep me in mind" is also one of the wording check's own tells: that hold is the other switch's.
  const brushOff = ["Roof is shot and the foundation has settled on 12 Elm.", { ...DRAFT, intent: "deal_available", propertyAddress: "12 Elm St", reply: "Appreciate it. Keep me in mind if anything rougher comes up." }];
  const half = await run(...brushOff);
  assert.deepEqual([half.status, half.autoSend.reason], ["draft", "needs a person: reads like a machine: keep me in mind"]);
  const brush = await run(...brushOff, { turnDowns: true, wording: true });
  assert.equal(brush.status, "scheduled", brush.autoSend?.reason);
  assert.match(brush.letGo.join(" | "), /brushes off a house they handed us/);
});

test("an owner who mentions a lawyer is never answered by the machine", async () => {
  const run = async (message, reply) => {
    _resetJobs();
    const { client, calls } = ghlStubFor(["lot-owner"]);
    const store = fakeStore();
    const { job } = await startReply({ client, locationId: "LOC", saved: withRelease({ wording: true, turnDowns: true }, { lotFinder: { bot: "send" } }), store, contactId: "c1", sendsEnabled: true, channel: "sms", message,
      deps: { draft: async () => ({ ...DRAFT, intent: "question", propertyAddress: "", reply }) } });
    await settle(); await settle();
    assert.equal(job.status, "done", job.error);
    return { d: await store.getReplyDraft(job.draftId), calls };
  };
  const plain = await run("Maybe, depends on the number", "Fair enough. What would you need to see?");
  assert.equal(plain.d.status, "scheduled", `an ordinary owner reply goes when Lots lets the bot send: ${plain.d.autoSend?.reason}`);
  for (const message of ["How did you get my number? My attorney will hear about this.", "This is harassment", "Is this a scam", "I'm going to report you"]) {
    const { d, calls } = await run(message, "Public records. Sorry to bother you.");
    assert.equal(d.status, "draft", message);
    assert.deepEqual([d.needsHuman, d.autoSend.reason, d.flags.includes(OWNER_LEGAL_HOLD)], [true, OWNER_LEGAL_HOLD, true], message);
    assert.ok(!calls.some(([m, p]) => m === "POST" && p === "/conversations/messages"), "nothing went to them");
  }
  assert.equal(OWNER_LEGAL_HOLD.includes("attorney"), false, "the reason never carries their words");
  for (const fine of ["Not interested, thanks", "The issue is the roof", "Call me tomorrow", "We live on Maple Court", "Yes, what would you offer?"]) assert.equal(ownerLegalWords(fine), "", fine);
});

/* ---------- Matt's standing answers (2026-12-31) ---------- */

// Matt, 2026-12-30: "i want the app and system to run by itself". What stays his whatever the bot
// drafts (proof of funds, paper, a commission, a list-back, "do you wholesale", a yes on a house we
// passed on) each waited for him to type much the same thing. A standing answer is that text,
// written once by him: it goes in place of the bot's draft, once a person, and he is told.
import { STANDING_EVENT, STANDING_LINE_DEFAULTS } from "./shared/standing-lines.js";
const withStanding = (lines, base = STARTER_SAVED) => ({ ...base, conversationAi: { ...base.conversationAi,
  standingLines: Object.fromEntries(Object.entries(lines).map(([k, v]) => [k, v === true ? { enabled: true, text: STANDING_LINE_DEFAULTS[k].text } : { enabled: true, text: v }])) } });
const POF_ASK = "The seller wants to see proof of funds before we go further.";
const pofDraft = { intent: "proof_of_funds", confidence: "high", needsHuman: true, humanReason: "they want proof of funds", reply: "Let me get that over to you today.", propertyAddress: "12 Elm St" };
const standingRun = async ({ saved, message = POF_ASK, draft = pofDraft, tags = ["agent"], store = negotiationStore(NEGOTIATION_OFFER), sendsEnabled = true } = {}) => {
  _resetJobs();
  const { client, calls } = ghlStubFor(tags);
  const { job } = await startReply({ client, locationId: "LOC", saved, store, contactId: "c1", sendsEnabled, message,
    deps: { draft: async () => ({ ...DRAFT, ...draft }) } });
  await settle(); await settle();
  assert.equal(job.status, "done", job.error);
  return { d: await store.getReplyDraft(job.draftId), store, client, calls, said: await store.listContactEvents("LOC", "c1", { types: [STANDING_EVENT] }) };
};

test("standing answers ship off, and an agent who asks for proof of funds still waits for Matt", async () => {
  for (const line of Object.values(normalizeAi({}).standingLines)) assert.equal(line.enabled, false);
  assert.equal(normalizeAi({ standingLines: { wholesale: { enabled: true, text: "  " } } }).standingLines.wholesale.enabled, false, "a line with no words is off");
  const { d, said } = await standingRun({ saved: STARTER_SAVED });
  assert.notEqual(d.status, "scheduled");
  assert.equal(d.standingLine, undefined);
  assert.equal(said.length, 0);
});

test("an agent who asks for proof of funds gets Matt's standing answer, in his words, once", async () => {
  const saved = withStanding({ proofOfFunds: true });
  const { d, said, store, client } = await standingRun({ saved });
  assert.equal(d.status, "scheduled", d.autoSend?.reason);
  assert.equal(d.reply, STANDING_LINE_DEFAULTS.proofOfFunds.text, "his words, not the bot's");
  assert.equal(d.replyBeforeStanding, pofDraft.reply, "what the bot had drafted stays on the row");
  assert.equal(d.standingLine, "proofOfFunds");
  assert.match(d.autoSend.reason, /your standing answer on proof of funds/);
  assert.deepEqual(said.map((e) => [e.type, e.data]), [[STANDING_EVENT, { key: "proofOfFunds" }]], "the record carries which answer went and nothing they wrote");

  // The queued text passes the checks made at the send, and his words are what GHL is handed.
  const posted = [];
  const sending = { call: async (path, opts = {}) => { if (path === "/conversations/messages" && opts.method === "POST") posted.push(opts.body?.message); return client.call(path, opts); } };
  const sent = await sendReplyDraft({ client: sending, store, locationId: "LOC", draftId: d.id, live: true, auto: true });
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.equal(sent.held, undefined, JSON.stringify(sent));
  assert.deepEqual(posted, [STANDING_LINE_DEFAULTS.proofOfFunds.text]);

  // They ask again: it was said once, so this one is Matt's.
  const again = await standingRun({ saved, store, message: "Any update on that proof of funds?" });
  assert.notEqual(again.d.status, "scheduled", "the second ask waits for him");
  assert.notEqual(again.d.reply, STANDING_LINE_DEFAULTS.proofOfFunds.text);
  assert.equal(again.said.length, 1);
});

test("a standing answer already on the record never goes a second time, and a record that can't be read counts as said", async () => {
  const saved = withStanding({ proofOfFunds: true });
  const seeded = negotiationStore(NEGOTIATION_OFFER);
  await seeded.appendContactEvents("LOC", "c1", [{ type: STANDING_EVENT, data: { key: "proofOfFunds" }, dedupeKey: "x" }]);
  assert.notEqual((await standingRun({ saved, store: seeded })).d.status, "scheduled");

  const other = negotiationStore(NEGOTIATION_OFFER);
  await other.appendContactEvents("LOC", "c1", [{ type: STANDING_EVENT, data: { key: "commission" }, dedupeKey: "x" }]);
  assert.equal((await standingRun({ saved, store: other })).d.status, "scheduled", "a different answer said earlier doesn't use this one up");

  const broken = negotiationStore(NEGOTIATION_OFFER);
  const read = broken.listContactEvents.bind(broken);
  broken.listContactEvents = async (loc, id, opts = {}) => { if ((opts.types || []).includes(STANDING_EVENT)) throw new Error("db down"); return read(loc, id, opts); };
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const { job } = await startReply({ client, locationId: "LOC", saved, store: broken, contactId: "c1", sendsEnabled: true, message: POF_ASK, deps: { draft: async () => ({ ...DRAFT, ...pofDraft }) } });
  await settle(); await settle();
  assert.notEqual((await broken.getReplyDraft(job.draftId)).status, "scheduled");
});

test("a standing answer never goes when the text asks a second thing, when his words break a money rule, with sends off, on a counter, or to a homeowner", async () => {
  const saved = withStanding({ proofOfFunds: true, commission: true });
  const held = async (why, args) => {
    const { d, said } = await standingRun({ saved, ...args });
    assert.notEqual(d.status, "scheduled", why);
    assert.equal(d.standingLine, undefined, why);
    assert.equal(said.length, 0, why);
  };
  await held("two questions in one text", { message: "Can you send proof of funds? Also, would you be paying my buyer agent commission?" });
  await held("a number that isn't ours", { saved: withStanding({ proofOfFunds: "Sure. We can go to $355,000 and proof of funds comes with it." }) });
  await held("sends off", { sendsEnabled: false });
  await held("a counter", { message: "Seller countered at 340k and wants to see proof of funds.", draft: { ...pofDraft, intent: "counter", counterAmount: 340000 } });
  await held("a homeowner", { tags: ["lot-owner"], saved: { ...saved, lotFinder: { bot: "send" } } });
  await held("an opt-out", { message: "Send proof of funds or stop texting me.", draft: { ...pofDraft, intent: "opt_out" } });
});

test("an agent who asks about a commission gets the commission answer, and one who asks if we wholesale gets nothing until Matt writes that line", async () => {
  const fee = await standingRun({ saved: withStanding({ commission: true }), message: "Happy to be your buyer's agent. Would you be paying my buyer agent commission?",
    draft: { intent: "question", confidence: "high", reply: "Good question, let me check on that.", propertyAddress: "12 Elm St" } });
  assert.equal(fee.d.status, "scheduled", fee.d.autoSend?.reason);
  assert.deepEqual([fee.d.reply, fee.d.standingLine], [STANDING_LINE_DEFAULTS.commission.text, "commission"]);

  const ask = { message: "Just so you know, my seller won't work with wholesalers. Are you the end buyer on 12 Elm?",
    draft: { intent: "question", confidence: "high", reply: "Good question, let me check on that.", propertyAddress: "12 Elm St" } };
  const blank = await standingRun({ saved: withStanding({ wholesale: true }), ...ask });
  assert.notEqual(blank.d.status, "scheduled", "the wholesale line ships with no words, so it is off");
  const worded = await standingRun({ saved: withStanding({ wholesale: "We buy with our own funds and sometimes bring in a partner to close." }), ...ask });
  assert.equal(worded.d.status, "scheduled", worded.d.autoSend?.reason);
  assert.equal(worded.d.standingLine, "wholesale");
});

test("a yes on a house we passed on gets Matt's standing answer, never a goodbye", async () => {
  _resetJobs();
  const { client } = ghlStubFor(["agent"]);
  const store = negotiationStore({ ...WALKED_OFFER });
  const { job } = await startReply({ client, locationId: "LOC", saved: withStanding({ afterPass: true }, YES_SAVED), store, contactId: "c1", sendsEnabled: true,
    message: "Good news, the seller is willing to accept your 261k, cash as-is",
    deps: { draft: async () => ({ ...DRAFT, confidence: "high", propertyAddress: "12 Elm St", intent: "acceptance", reply: "We've actually moved on from this one for now. Anything else that needs work?" }) } });
  await settle(); await settle();
  assert.equal(job.status, "done", job.error);
  const d = await store.getReplyDraft(job.draftId);
  assert.equal(d.status, "scheduled", d.autoSend?.reason);
  assert.equal(d.reply, STANDING_LINE_DEFAULTS.afterPass.text);
  assert.equal(d.yesAfterPass?.offerId, "o1", "the row still says they said yes after we passed");
  assert.doesNotMatch(d.reply, /moved on/i);
});

test("the first-draft answers for paper and a list-back pass the checks their own questions raise", async () => {
  const plain = { intent: "question", confidence: "high", reply: "Good question, let me check on that.", propertyAddress: "12 Elm St" };
  for (const [key, message] of [["paper", "I just emailed over the purchase and sale agreement for you to sign."], ["listBack", "If you buy it, would you list it back with me when you resell?"]]) {
    const off = await standingRun({ saved: STARTER_SAVED, message, draft: plain });
    assert.notEqual(off.d.status, "scheduled", `${key}: the premise, this waits for Matt today`);
    const on = await standingRun({ saved: withStanding({ [key]: true }), message, draft: plain });
    assert.equal(on.d.status, "scheduled", `${key}: ${on.d.autoSend?.reason}`);
    assert.deepEqual([on.d.reply, on.d.standingLine], [STANDING_LINE_DEFAULTS[key].text, key]);
  }
});
