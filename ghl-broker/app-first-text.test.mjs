// app-first-text.test.mjs — the app writes the first text to a new listing
// agent, not the GHL workflow (Matt, 2026-10-04).
//
// The workflow sent every agent the same template: "I'm in Seattle and
// looking for my next flip project anywhere in greater Seatac" — to Pierce
// and Snohomish agents too. The bot writes each one in Matt's voice and
// names only the county the listing is in. GHL puts "No worries if not can
// stop lmk" on the end itself, so the bot never writes a sign-off.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "app-first-text-test-"));
process.env.OUTREACH_IMPORTS_ENABLED = "true";

const { outboundOpening, OPENING_MOVES, WHO_WE_ARE, openerPlan } = await import("./conversation-prompt.js");
const { outboundDescriptor, humanHasThread, previewProactive, writeShorterFirstText, writeWithoutOverused, startProactive, sendReplyDraft, lastLineIsOurFirstText } = await import("./reply-agent.js");
const { normalizeOpener, openerVoice, countyName, openerVariant, stripSignOff, overusedPhrases, streetName, DEFAULT_OPENER_EXAMPLES, LEGACY_DEFAULT_OPENER_EXAMPLES, PREVIOUS_DEFAULT_OPENER_EXAMPLES, PLAIN_DEFAULT_OPENER_EXAMPLES, OPENER_MAX_CHARS } = await import("./shared/outreach-opener.js");
const { normalizeOutreachAutopilot, startOutreachSweep, _resetJobs } = await import("./outreach-sweep.js");
const { store } = await import("./store.js");
const { default: createOutreachRouter } = await import("./routes/outreach.js");

// What the bot is told to write, without the carrier rule's list of words.
const ask = (o) => outboundOpening({ kind: "outreach_open", address: "1911 9th Ave W, Seattle, WA 98119", ...o });

/* ---------- the prompt ---------- */

test("the first text names no county and no house number — 'I flip houses around Whatcom County' and a full address read like a mass text", () => {
  const t = ask({ county: "Pierce", examples: DEFAULT_OPENER_EXAMPLES });
  assert.match(t, /Name no county and no region/);
  assert.match(t, /their listing on 9th Ave W/, "the listing by street name");
  assert.match(t, /the street name only, never the house number/);
  assert.doesNotMatch(t, /1911|98119/, "no house number or ZIP anywhere in what it's told");
  assert.doesNotMatch(t.replace(/no region \([^)]*\)/, ""), /Pierce|Seatac|King County|Snohomish/i);
});

test("the first text never writes its own sign-off, because GHL adds 'Thanks, Matt' and 'No worries if not can stop'", () => {
  const t = ask({ county: "King", examples: DEFAULT_OPENER_EXAMPLES });
  assert.match(t, /NO sign-off/);
  assert.match(t, /no opt-out line/);
  assert.match(t, /adds "Thanks, Matt" and "No worries if not can stop" on the end by itself/);
  assert.match(t, /under 160 characters/, "short first texts get answered, and GHL's two lines still fit");
});

test("a first text the bot signed anyway reaches the agent with one 'Thanks, Matt', not two", () => {
  const body = "Hey Dana, 1911 9th Ave W caught my eye. I'm looking for a flip anywhere in King County. Is that one a bit of a project?";
  for (const tail of [" Thanks, Matt", " - Matt", "\n\nThanks!\nMatt", " Thanks!", " Best, Matthew Shepherd", " No worries if not can stop lmk", " Thanks, Matt\nNo worries if not can stop"]) {
    assert.equal(stripSignOff(body + tail, { names: ["Matt"] }), body, JSON.stringify(tail));
  }
  const ears = "Hi Dana, any other fixers in King, I'm all ears. Thanks, Matt";
  assert.equal(stripSignOff(ears, { names: ["Matt"] }), "Hi Dana, any other fixers in King, I'm all ears.", "the sentence keeps its full stop");
  for (const fine of ["Hi Matt, came across your listing. Is it a bit of a project?", "Thanks for the reply Dana, is it a project?", "Is it a bit of a project, Matt?"]) {
    assert.equal(stripSignOff(fine, { names: ["Matt"] }), fine, "a name or a thanks inside the text stays");
  }
});

test("the first text's draft comes back with the sign-off taken off before anyone reads it", async () => {
  const saved = { aiApiKey: "test-key", conversationAi: { enabled: true, persona: { name: "Matt" } }, outreachAutopilot: { opener: { mode: "ai" } } };
  const draft = async () => ({ reply: "Hey Dana, 12 Elm St caught my eye. Is that one a bit of a project? Thanks, Matt", summary: "s", confidence: "high", needsHuman: false });
  const r = await previewProactive({ client: { call: async () => ({}) }, locationId: "loc-signoff", saved, store, contactId: "", kind: "outreach_open", name: "Dana",
    subject: { address: "12 Elm St, Tacoma, WA", county: "Pierce" }, deps: { draft } });
  assert.equal(r.reply, "Hey Dana, 12 Elm St caught my eye. Is that one a bit of a project?");
  const other = await previewProactive({ client: { call: async () => ({}) }, locationId: "loc-signoff", saved, store, contactId: "", kind: "buyer_pulse", name: "Dana",
    subject: {}, deps: { draft } }).catch(() => null);
  assert.match(other?.reply || other?.skipped || "none", /Thanks, Matt$/, "only the cold open and its nudge are trimmed");
});

test("the first text is written in Matt's voice: his examples are in the prompt, and another agent leads with another one", () => {
  const examples = ["one {county}", "two {county}", "three {county}"];
  const a = ask({ county: "King", examples, variant: 0 });
  const b = ask({ county: "King", examples, variant: 1 });
  assert.match(a, /HOW MATT WRITES THESE[^:]*: "one \{county\}" \/ "two \{county\}" \/ "three \{county\}"/);
  assert.match(b, /HOW MATT WRITES THESE[^:]*: "two \{county\}"/);
  assert.match(a, /never copy one word for word/i);
});

test("a hundred agents a day don't all get Matt's template word for word — the first five live samples were the same text", () => {
  const t = ask({ county: "King", examples: ["Yo {first}, {street} in {county}?"], variant: 0 });
  const rules = t.split("HOW MATT WRITES")[0];
  assert.doesNotMatch(rules, /came across|pretty turnkey|all ears/i, "the instructions don't dictate one example's wording");
  assert.match(t, /OPENING MOVE for this one/);
  assert.match(t, /no two should read the same/);
});

test("the first text doesn't read like AI: no dashes, no exclamation marks, no 'reaching out'", () => {
  const t = ask({ county: "King", examples: DEFAULT_OPENER_EXAMPLES });
  assert.match(t, /no dashes/);
  assert.match(t, /no exclamation marks/);
  assert.match(t, /"I'm reaching out"/);
});

test("the first text may name the listing's own town and nothing wider", () => {
  const t = ask({ county: "Island", city: "Oak Harbor", examples: DEFAULT_OPENER_EXAMPLES });
  assert.match(t, /their listing on 9th Ave W in Oak Harbor/);
  assert.match(t, /the listing's own town is fine/);
  assert.doesNotMatch(ask({ examples: DEFAULT_OPENER_EXAMPLES }), / in the area|anywhere in/);
});

test("the follow-up to a first text that got no answer names the same county", () => {
  const t = outboundOpening({ kind: "outreach_nudge", address: "12 Elm St, Tacoma, WA", county: "Pierce" });
  assert.match(t, /it's Pierce County and nowhere else/);
  assert.match(t, /No sign-off and no opt-out line/);
  assert.doesNotMatch(outboundOpening({ kind: "outreach_nudge", address: "12 Elm St, Tacoma, WA" }), /County and nowhere else/);
});

test("the reply agent hands the prompt the listing's county and Matt's saved examples", () => {
  const saved = { outreachAutopilot: { opener: { examples: ["Hi {first}, {street} in {county}?"] } } };
  const o = outboundDescriptor({ kind: "outreach_open", offer: null, saved,
    subject: { address: "12 Elm St, Tacoma, WA", hookDom: 80, county: "Pierce County", city: "Tacoma", variant: 7 } });
  assert.equal(o.county, "Pierce");
  assert.deepEqual(o.examples, ["Hi {first}, {street} in {county}?"]);
  assert.equal(o.variant, 7);
  const plain = outboundDescriptor({ kind: "outreach_open", offer: null, saved: {}, subject: { address: "x" } });
  assert.deepEqual(plain.templates, DEFAULT_OPENER_EXAMPLES, "Matt's texts, filled in as written");
  assert.deepEqual(plain.examples, PLAIN_DEFAULT_OPENER_EXAMPLES, "the voice the model writes in when it writes one");
  const nudge = outboundDescriptor({ kind: "outreach_nudge", offer: null, saved: {}, subject: { address: "x", county: "King" } });
  assert.equal(nudge.county, "King");
});

/* ---------- the examples ---------- */

test("an opener example carrying the stop line is dropped, so the agent never gets it twice", () => {
  const o = normalizeOpener({ examples: ["Hi {first}, saw {street}. No worries if not can stop lmk", "Hey {first}, {street} a project?"] });
  assert.deepEqual(o.examples, ["Hey {first}, {street} a project?"]);
  assert.deepEqual(normalizeOpener({}).examples, DEFAULT_OPENER_EXAMPLES, "unset is Matt's defaults");
  assert.deepEqual(normalizeOpener({ examples: ["Hey {first}, {street} a project? Thanks, Matt"] }).examples, ["Hey {first}, {street} a project?"],
    "an example signed 'Thanks, Matt' would teach the bot to sign off");
  assert.deepEqual(normalizeOpener({ examples: "one\n\ntwo" }).examples, ["one", "two"], "the Settings box splits on blank lines");
  assert.ok(DEFAULT_OPENER_EXAMPLES.every((x) => !/can stop/i.test(x)));
  assert.deepEqual(normalizeOutreachAutopilot({}).opener.examples, DEFAULT_OPENER_EXAMPLES, "kept on the outreach settings");
});

test("the old long defaults Settings saved word for word become the new short ones, and a long example of Matt's own goes as written but never teaches the model", () => {
  assert.deepEqual(normalizeOpener({ examples: LEGACY_DEFAULT_OPENER_EXAMPLES }).examples, DEFAULT_OPENER_EXAMPLES, "the live list is the old defaults, saved verbatim");
  assert.deepEqual(normalizeOpener({ examples: LEGACY_DEFAULT_OPENER_EXAMPLES.join("\n\n") }).examples, DEFAULT_OPENER_EXAMPLES, "or as the Settings box sends it");
  const mine = "Hey {first}, {street} looks like my kind of house. A bit of a project?";
  assert.deepEqual(normalizeOpener({ examples: [...LEGACY_DEFAULT_OPENER_EXAMPLES, mine] }).examples, [mine], "Matt's own stays, the old ones go");
  const long = `Hi {first}, ${"I really like old houses with character and good bones. ".repeat(4)}Is {street} one of them?`;
  assert.ok(long.length > 220);
  // 2026-10-20: dropping it made the page come back with the defaults
  // ("it won't let me save"). His text goes as he wrote it; the model, which
  // writes the turnkey seats, only learns from the short ones.
  assert.deepEqual(normalizeOpener({ examples: [long, mine] }).examples, [long, mine]);
  assert.deepEqual(openerVoice(normalizeOpener({ examples: [long, mine] })), [mine]);
});

test("the county reads the same from RentCast or from the sweep's county key", () => {
  assert.equal(countyName("King"), "King");
  assert.equal(countyName("Snohomish County"), "Snohomish");
  assert.equal(countyName("", "Pierce, WA"), "Pierce");
  assert.equal(countyName("", null), "");
  assert.equal(openerVariant("c-1", 4), openerVariant("c-1", 4), "the same agent, the same lead example");
});

/* ---------- a reply to it ---------- */

test("an agent who answers the app's first text within minutes gets an answer, even with GHL's stop line on what we sent", async () => {
  const stamp = new Date(Date.now() - 4 * 60000).toISOString().slice(0, 16).replace("T", " ");
  const ours = "Hey Dana, 1911 9th Ave W caught my eye. I'm looking for a flip anywhere in King County right now. Is that one a bit of a project?";
  const sent = { listReplyDrafts: async () => [{ id: "d1", contactId: "c1", status: "sent", sentText: ours }] };
  for (const footer of ["No worries if not can stop lmk", "Reply STOP to end"]) {
    const transcript = `[${stamp}] US sms: ${ours} ${footer}\n[${stamp}] THEM sms: Yes it needs a full remodel`;
    assert.equal(await humanHasThread({ store: sent, locationId: "LOC", contactId: "c1", transcript, minutes: 30 }), null, footer);
  }
});

/* ---------- the import ---------- */

await store.init();
const LOC = "loc-first-text";

let made = 0;
function ghlClient() {
  return {
    async call(pathname, opts = {}) {
      const method = opts.method || "GET";
      if (/\/customFields$/.test(pathname)) return method === "POST" ? { customField: { id: `f-${opts.body?.name}`, fieldKey: `contact.${opts.body?.name}` } } : { customFields: [] };
      if (/\/contacts\/search\/duplicate/.test(pathname)) return { contact: null };
      if (method === "POST" && pathname === "/contacts/") return { contact: { id: `c-new-${++made}` } };
      return {};
    },
  };
}

async function batchWith(name, agents, loc = LOC) {
  const batch = await store.createOutreachBatch(loc, { name, autoNamed: false });
  await store.upsertOutreachAgents(loc, batch.id, agents.map((a, i) => ({
    agentKey: a.key, doc: { name: a.key, firstName: a.key, phone: `20655531${String(i).padStart(2, "0")}`, brokerage: "Test Realty", hook: a.hook, listingCount: a.listingCount || 1, ghl: {} },
  })));
  return batch;
}

test("the first text says nothing about the house — 'dates back to the 60s, always curious what's behind those walls' was the spammy part", async () => {
  const seen = [];
  const router = createOutreachRouter({ resolveLocation: () => ({ locationId: LOC, client: ghlClient() }),
    firstTouch: async (a) => { seen.push(a.hook); return { job: { id: "j-house" } }; } });
  const batch = await batchWith("Autopilot · Mason, WA", [
    { key: "fresh", listingCount: 4, hook: { address: "961 N Potlatch Dr, Shelton, WA", price: 300000, dom: 95, county: "Mason", city: "Shelton", yearBuilt: 1958, beds: 3, sqft: 980, lotSize: 30000, priceCut: true } },
    // A row pulled before 2026-10-05: no priceCut, but its score has the cut.
    { key: "older", hook: { address: "5 Bay St, Shelton, WA", dom: 20, county: "Mason", yearBuilt: 1972, components: [{ key: "cuts", points: 12 }] } },
  ]);
  await router.importAgents({ locationId: LOC, client: ghlClient(), agentKeys: ["fresh", "older"], batchId: batch.id, dryRun: false, applyTag: false, openWith: "app" });
  assert.equal(seen[0].yearBuilt, 1958);
  assert.equal(seen[0].lotSize, 30000);
  assert.equal(seen[0].listingCount, 4);
  assert.equal(seen[0].priceCut, true);
  assert.equal(seen[1].priceCut, true, "an older row's score still says the price came down");

  const o = outboundDescriptor({ kind: "outreach_open", offer: null, saved: {},
    subject: { address: seen[0].address, hookDom: seen[0].dom, county: "Mason", city: "Shelton", house: seen[0] } });
  assert.deepEqual(o.details, ["it's in Shelton", "built in the 1950s", "3 bedrooms, on the small side", "it sits on a big lot",
    "it has been on the market a while", "the price has come down since it listed", "this agent has a few other listings out right now"]);
  const t = outboundOpening(o);
  assert.doesNotMatch(t, /WHAT TO NOTICE|1950s|big lot|on the market a while|price has come down/);
  assert.match(t, /Say nothing about the house itself: not its age, size, lot, look/);
  assert.match(t, /No compliments, no jokes/);
  assert.match(t, /their listing on N Potlatch Dr in Shelton/, "the street and its town are still named");
});

test("an agent picked for a turnkey seat gets the turnkey first text, not 'is this one a project?' — 79 of 80 did", async () => {
  const L = "loc-first-text-turnkey";
  const seen = [];
  let refuse = true;
  const router = createOutreachRouter({ resolveLocation: () => ({ locationId: L, client: ghlClient() }),
    firstTouch: async (a) => { seen.push(a); return refuse && a.hook.address?.startsWith("7 ") ? { skipped: "no room" } : { job: { id: `j-tk-${seen.length}` } }; } });
  const finished = (address) => ({ address, price: 650000, dom: 30, county: "King", city: "Kent", yearBuilt: 2004, turnkey: true });
  const batch = await batchWith("Autopilot · King, WA", [
    { key: "seat", hook: finished("3 Shine Ct, Kent, WA") },
    { key: "refused", hook: finished("7 Shine Ct, Kent, WA") },
  ], L);
  const r = await router.importAgents({ locationId: L, client: ghlClient(), agentKeys: ["seat", "refused"], batchId: batch.id, dryRun: false, applyTag: false, openWith: "app" });
  assert.equal(seen[0].hook.turnkey, true, "the import hands the flag to the first text");
  const o = outboundDescriptor({ kind: "outreach_open", offer: null, saved: {},
    subject: { address: seen[0].hook.address, county: seen[0].hook.county, city: seen[0].hook.city, house: seen[0].hook } });
  assert.equal(o.turnkey, true);
  assert.match(outboundOpening(o), /LOOKS FINISHED/);

  // A skip written before this fix carried no flag: the retry reads the agent's row.
  const refusedId = r.results.find((x) => x.agentKey === "refused").contactId;
  await store.appendContactEvents(L, refusedId, [{ type: "outreach_open_skipped", party: "agent", at: new Date().toISOString(),
    data: { reason: "old build", hook: { address: "7 Shine Ct, Kent, WA", county: "King" }, tries: 2 }, dedupeKey: `outreach_open_skipped:${refusedId}:old` }]);
  refuse = false;
  seen.length = 0;
  await router.retryFirstTexts({ locationId: L, client: ghlClient() });
  const again = seen.find((a) => a.contactId === refusedId);
  assert.ok(again, "the refused one is tried again");
  assert.equal(again.hook.turnkey, true, "the skipped retry keeps the flag");
  assert.equal(again.hook.address, "7 Shine Ct, Kent, WA");
});

test("a turnkey seat whose first text a deploy lost is sent the turnkey text too", async () => {
  const L = "loc-first-text-turnkey-lost";
  const asked = [];
  const router = createOutreachRouter({ resolveLocation: () => ({ locationId: L, client: ghlClient() }),
    firstTouch: async (a) => { asked.push(a); return { job: { id: `j-${asked.length}` } }; } });
  const batch = await batchWith("Autopilot · King, WA", [
    { key: "dropped", hook: { address: "11 Done Ln, Auburn, WA", county: "King", city: "Auburn", turnkey: true } },
  ], L);
  const r = await router.importAgents({ locationId: L, client: ghlClient(), agentKeys: ["dropped"], batchId: batch.id, dryRun: false, applyTag: false, openWith: "app" });
  await store.createReplyDraft({ locationId: L, contactId: "nobody", status: "draft", channel: "sms", reply: "Hi", outbound: { kind: "outreach_open" }, updatedAt: new Date().toISOString() });
  asked.length = 0;
  // The first try was dropped in memory: nothing written, no draft.
  const later = await router.retryFirstTexts({ locationId: L, client: ghlClient(), now: Date.now() + 3 * 3600000 });
  assert.equal(later.retried, 1);
  assert.equal(asked[0].contactId, r.results[0].contactId);
  assert.equal(asked[0].hook.turnkey, true, "the lost retry keeps the flag");
  assert.equal(asked[0].hook.city, "Auburn");
});

test("a first text that went says which one it was: its variant, opening move, turnkey seat, length, and whether a person changed it", async () => {
  const L = "loc-first-text-plan";
  const saved = { aiApiKey: "test-key", outreachAutopilot: { opener: { mode: "ai" } }, conversationAi: { enabled: true, parties: { agent: { outreach: { enabled: true } } } } };
  const client = { call: async (p) => (p === "/conversations/messages" ? { messageId: "m-plan" } : {}) };
  const reply = "Hi Dana, saw 3 Shine Ct in Kent and it looks pretty finished. Do you ever get ones that need a little work?";
  const subject = { address: "3 Shine Ct, Kent, WA", county: "King", city: "Kent", variant: 7, house: { yearBuilt: 1958, turnkey: true } };
  const { job, skipped } = await startProactive({ client, locationId: L, saved, store, contactId: "c-plan", kind: "outreach_open", subject,
    deps: { draft: async () => ({ reply, summary: "s", confidence: "high", needsHuman: false }) } });
  assert.ok(job, skipped);
  for (let i = 0; i < 100 && !["done", "held", "error"].includes(job.status); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(job.status, "done", job.error || job.heldReason);
  const d = await store.getReplyDraft(job.draftId);
  const plan = openerPlan(outboundDescriptor({ kind: "outreach_open", offer: null, saved, subject }));
  assert.equal(d.outbound.variant, 7);
  assert.equal(d.outbound.move, 7 % OPENING_MOVES.length);
  assert.equal(d.outbound.who, 7 % WHO_WE_ARE.length);
  assert.equal(d.outbound.notice, "", "nothing about the house");
  assert.equal(d.outbound.style, "plain");
  assert.equal(d.outbound.turnkey, true);
  assert.equal(d.outbound.examplesHash, plan.examplesHash);
  assert.ok(d.outbound.examplesHash, "which examples it was written from");

  const edited = `${reply} Happy to chat.`;
  await sendReplyDraft({ client, store, locationId: L, draftId: d.id, text: edited, live: true });
  const [sent] = await store.listContactEvents(L, "c-plan", { types: ["outreach_sent"] });
  assert.equal(sent.data.variant, 7);
  assert.equal(sent.data.openingMove, 7 % OPENING_MOVES.length);
  assert.equal(sent.data.turnkey, true);
  assert.equal(sent.data.chars, edited.length);
  assert.equal(sent.data.edited, true);
  assert.equal(sent.data.style, "plain", "replies can be read by style");
  assert.equal(openerPlan({ examples: ["a", "b"], variant: 3 }).lead, "b", "the lead example is the one the prompt leads with");
});

test("each agent still gets its own opening move, so a day's batch doesn't read the same", () => {
  const details = ["it's in Packwood", "built in the 1960s", "3 bedrooms", "it sits on a big lot", "it has been on the market a while"];
  const moves = new Set();
  for (let v = 0; v < 20; v++) {
    const t = ask({ county: "Lewis", examples: DEFAULT_OPENER_EXAMPLES, details, variant: v });
    moves.add(/OPENING MOVE for this one: ([^.]*)\./.exec(t)[1]);
    assert.doesNotMatch(t, /WHAT TO NOTICE|1960s/);
  }
  assert.equal(moves.size, OPENING_MOVES.length, "every opening move is used");
  assert.ok(OPENING_MOVES.every((m) => !/noticed|catching your eye/.test(m)), "no move starts from a remark about the house");
});

test("each agent gets its own way of saying who we are — 30 of the 45 drafts on 2026-10-05 said 'hunting for my next flip'", () => {
  const whos = new Set();
  for (let v = 0; v < 30; v++) whos.add(/WHO YOU ARE, for this one: ([^.]*)\./.exec(ask({ county: "Kitsap", variant: v }))[1]);
  assert.equal(whos.size, WHO_WE_ARE.length, "every one is used");
  const t = ask({ county: "Kitsap", variant: 0 });
  assert.match(t, /"touching base", "came across" or "hunting"/, "hunting is out");
  assert.doesNotMatch(t.split("HOW MATT WRITES")[0], /say you're in Seattle looking for your next flip/, "the rules don't dictate one introduction");
  assert.ok(WHO_WE_ARE.every((w) => !/seattle|flip/i.test(w)), "a few plain words, no 'Seattle flipper'");
  assert.match(t, /Say "fix up" or "renovate" rather than "flip"/);
});

test("a first text still saying 'hunting' or 'Seattle flipper' after being told not to is written again once without it", async () => {
  assert.deepEqual(overusedPhrases("I'm a Seattle flipper hunting my next project. 12 Elm caught my eye."), ["hunting", "Seattle flipper", "caught my eye"]);
  assert.deepEqual(overusedPhrases("12 Elm caught my eye.", { allow: ["caught my eye"] }), []);
  const draft = { reply: "Hi Amy, 231 Central St caught my eye. I'm a Seattle flipper hunting anywhere in Thurston County. Is it a bit of a fixer?" };
  const asked = [];
  const clean = { reply: "Hi Amy, 231 Central St caught my eye. I renovate older homes and I'm looking anywhere in Thurston County. Is it a bit of a fixer?" };
  const r = await writeWithoutOverused({ draft, kind: "outreach_open", variant: 0, redraft: async (w) => { asked.push(w); return clean; } });
  assert.deepEqual(asked, [["hunting", "Seattle flipper", "caught my eye"]], "no opening may say 'caught my eye' any more");
  assert.equal(r, clean);
  const other = await writeWithoutOverused({ draft: clean, kind: "outreach_open", variant: 1, redraft: async (w) => ({ reply: clean.reply.replace("caught my eye", "stood out"), w }) });
  assert.match(other.reply, /stood out/, "and is written again without it");
  assert.deepEqual(overusedPhrases("Those 50s builds usually have good bones, and I have a soft spot for them."), ["good bones", "soft spot"]);
  assert.equal(await writeWithoutOverused({ draft, kind: "agent_pulse", redraft: async () => { throw new Error("not asked"); } }), draft, "only the first text");
  assert.equal(await writeWithoutOverused({ draft, kind: "outreach_open", variant: 1, redraft: async () => ({ reply: "We pay cash for houses." }) }), draft, "never trades it for carrier words");
  assert.match(ask({ county: "King", overused: ["hunting"] }), /YOUR LAST DRAFT SAID "hunting", WHICH MOST OF TODAY'S AGENTS ARE GETTING/);
  assert.ok(DEFAULT_OPENER_EXAMPLES.every((x) => !/seattle flipper|hunting/i.test(x)), "the examples don't teach them either");
});

test("a first text over 160 characters is written again shorter once — the plain one is about 120", async () => {
  assert.equal(OPENER_MAX_CHARS, 160);
  const long = { reply: "x".repeat(288), summary: "s" };
  const asked = [];
  const short = await writeShorterFirstText({ draft: long, kind: "outreach_open", redraft: async (n) => { asked.push(n); return { reply: "y".repeat(150) }; } });
  assert.deepEqual(asked, [288]);
  assert.equal(short.reply.length, 150);
  assert.match(ask({ county: "King", tooLong: 288 }), /YOUR LAST DRAFT WAS 288 CHARACTERS: write it again under 160/);
  const fine = { reply: "z".repeat(155) };
  assert.equal(await writeShorterFirstText({ draft: fine, kind: "outreach_open", redraft: async () => { throw new Error("not asked"); } }), fine);
  assert.equal(await writeShorterFirstText({ draft: long, kind: "agent_pulse", redraft: async () => { throw new Error("not asked"); } }), long, "only the first text");
  const cold = await writeShorterFirstText({ draft: long, kind: "agent_pulse", outbound: { coldOpen: true }, redraft: async () => ({ reply: "y".repeat(150) }) });
  assert.equal(cold.reply.length, 150, "and a cold agent's fresh-listing check-in, which is a first text in all but name");
  const o = outboundDescriptor({ kind: "agent_pulse", offer: null, saved: {}, subject: { reason: "fresh_listing", segment: "cold", listing: { street: "1 A St" } } });
  assert.equal(o.coldOpen, true);
  assert.equal(outboundDescriptor({ kind: "agent_pulse", offer: null, saved: {}, subject: { reason: "fresh_listing", segment: "engaged", listing: { street: "1 A St" } } }).coldOpen, false);
  const pitched = await writeShorterFirstText({ draft: long, kind: "outreach_open", redraft: async () => ({ reply: "We pay cash, as-is." }) });
  assert.equal(pitched, long, "a shorter one that pitches cash isn't taken");
});

test("the first text is plain, with no jokes and no remarks about the house — Matt: 'slightly spammy … more approachable and like a human'", () => {
  const t = ask({ county: "King", examples: DEFAULT_OPENER_EXAMPLES });
  assert.match(t, /the way a real person texts someone they haven't met: plain, polite and easy to answer/);
  assert.match(t, /must not read like marketing or a mass text/);
  assert.match(t, /No compliments, no jokes, no clever lines/);
  assert.doesNotMatch(t, /PERSONALITY|uglier the better|a little funny|WHAT TO NOTICE/);
  assert.ok(DEFAULT_OPENER_EXAMPLES.every((x) => !/character|bones|kitchen|soft spot|excited|\{county\}/i.test(x)), "the examples don't teach a remark or a county");
  assert.deepEqual(normalizeOpener({ examples: PREVIOUS_DEFAULT_OPENER_EXAMPLES }).examples, DEFAULT_OPENER_EXAMPLES, "yesterday's defaults, saved word for word, become today's");
});

test("a first text lost to a deploy restart (no draft, no skip written) is sent by the next run", async () => {
  const L = "loc-first-text-lost";
  const asked = [];
  const router = createOutreachRouter({ resolveLocation: () => ({ locationId: L, client: ghlClient() }),
    firstTouch: async (a) => { asked.push(a); return { job: { id: `j-${asked.length}` } }; } });
  const batch = await batchWith("Autopilot · Island, WA", [
    { key: "lost", hook: { address: "5392 Shore Meadow Rd, Clinton, WA", county: "Island" } },
    { key: "drafted", hook: { address: "1 Beach Rd, Langley, WA", county: "Island" } },
  ], L);
  const r = await router.importAgents({ locationId: L, client: ghlClient(), agentKeys: ["lost", "drafted"], batchId: batch.id, dryRun: false, applyTag: false, openWith: "app" });
  const [lost, drafted] = r.results.map((x) => x.contactId);
  await store.createReplyDraft({ locationId: L, contactId: drafted, status: "draft", channel: "sms", reply: "Hi", outbound: { kind: "outreach_open" }, updatedAt: new Date().toISOString() });
  asked.length = 0;

  assert.equal((await router.retryFirstTexts({ locationId: L, client: ghlClient() })).retried, 0, "not while it could still be on its lane");
  const later = await router.retryFirstTexts({ locationId: L, client: ghlClient(), now: Date.now() + 3 * 3600000 });
  assert.equal(later.retried, 1);
  assert.equal(asked[0].contactId, lost, "the one with a draft is in the outbox, not lost");
  assert.equal(asked[0].hook.address, "5392 Shore Meadow Rd, Clinton, WA");
  assert.equal(asked[0].hook.county, "Island");
});

test("the first text knows the county the listing is in, or the county the sweep was reading", async () => {
  const seen = [];
  const router = createOutreachRouter({ resolveLocation: () => ({ locationId: LOC, client: ghlClient() }),
    firstTouch: async (a) => { seen.push(a.hook); return { job: { id: `j${seen.length}` } }; } });
  const batch = await batchWith("Autopilot · Pierce, WA", [
    { key: "own", hook: { address: "12 Elm St, Tacoma, WA", price: 400000, dom: 90, county: "Pierce", city: "Tacoma" } },
    { key: "old", hook: { address: "14 Elm St, Tacoma, WA", price: 410000, dom: 70 } },
  ]);
  const r = await router.importAgents({ locationId: LOC, client: ghlClient(), agentKeys: ["own", "old"], batchId: batch.id,
    dryRun: false, applyTag: false, openWith: "app", county: "Pierce, WA" });
  assert.equal(r.opened, 2);
  assert.deepEqual(seen.map((h) => h.county), ["Pierce", "Pierce"]);
  assert.equal(seen[0].city, "Tacoma");
  assert.equal(seen[0].brokerage, "Test Realty");
});

test("an agent created in GHL whose first text didn't go is texted on the next run, not lost", async () => {
  let refuse = true;
  const asked = [];
  const router = createOutreachRouter({ resolveLocation: () => ({ locationId: LOC, client: ghlClient() }),
    firstTouch: async (a) => { asked.push(a); return refuse ? { skipped: "the rest of today's drafts are kept for people who text us" } : { job: { id: "j-ok" } }; } });
  const batch = await batchWith("Autopilot · King, WA", [{ key: "capped", hook: { address: "9 Cold Creek Rd, Kent, WA", price: 500000, dom: 60, county: "King" } }]);
  const r = await router.importAgents({ locationId: LOC, client: ghlClient(), agentKeys: ["capped"], batchId: batch.id, dryRun: false, applyTag: false, openWith: "app" });
  const contactId = r.results[0].contactId;
  assert.match(r.results[0].opened.skipped, /kept for people/);
  const skips = await store.listContactEvents(LOC, contactId, { types: ["outreach_open_skipped"] });
  assert.equal(skips.length, 1);
  assert.equal(skips[0].data.hook.county, "King");

  refuse = false;
  const again = await router.retryFirstTexts({ locationId: LOC, client: ghlClient() });
  assert.equal(again.opened, 1);
  assert.equal(asked.at(-1).contactId, contactId);
  assert.equal(asked.at(-1).hook.address, "9 Cold Creek Rd, Kent, WA");
});

test("a first text is tried three times in all, and never again once it went", async () => {
  const asked = [];
  const router = createOutreachRouter({ resolveLocation: () => ({ locationId: LOC, client: ghlClient() }),
    firstTouch: async (a) => { asked.push(a.contactId); return { skipped: "no" }; } });
  const batch = await batchWith("Autopilot · Snohomish, WA", [{ key: "stuck", hook: { address: "3 Oak Ave, Everett, WA", county: "Snohomish" } }]);
  const r = await router.importAgents({ locationId: LOC, client: ghlClient(), agentKeys: ["stuck"], batchId: batch.id, dryRun: false, applyTag: false, openWith: "app" });
  const contactId = r.results[0].contactId;
  await router.retryFirstTexts({ locationId: LOC, client: ghlClient() });
  await router.retryFirstTexts({ locationId: LOC, client: ghlClient() });
  await router.retryFirstTexts({ locationId: LOC, client: ghlClient() });
  assert.equal(asked.filter((c) => c === contactId).length, 3, "the import, then two retries");

  // Someone else's skip, then the text going, ends theirs.
  const batch2 = await batchWith("Autopilot · Kitsap, WA", [{ key: "went", hook: { address: "5 Bay St, Bremerton, WA", county: "Kitsap" } }]);
  const r2 = await router.importAgents({ locationId: LOC, client: ghlClient(), agentKeys: ["went"], batchId: batch2.id, dryRun: false, applyTag: false, openWith: "app" });
  await store.appendContactEvents(LOC, r2.results[0].contactId, [{ type: "outreach_sent", party: "agent", at: new Date().toISOString(), data: {}, dedupeKey: "sent-went" }]);
  const before = asked.length;
  await router.retryFirstTexts({ locationId: LOC, client: ghlClient() });
  assert.equal(asked.slice(before).includes(r2.results[0].contactId), false);
});

test("a first text whose draft failed on its lane is written down to try again", async () => {
  let settle;
  const router = createOutreachRouter({ resolveLocation: () => ({ locationId: LOC, client: ghlClient() }),
    firstTouch: async (a) => { settle = a.onSettled; return { job: { id: "j-lane" } }; } });
  const batch = await batchWith("Autopilot · Thurston, WA", [{ key: "lane", hook: { address: "8 Pine St, Olympia, WA", county: "Thurston" } }]);
  const r = await router.importAgents({ locationId: LOC, client: ghlClient(), agentKeys: ["lane"], batchId: batch.id, dryRun: false, applyTag: false, openWith: "app" });
  settle({ status: "error", error: "model overloaded" });
  await new Promise((res) => setTimeout(res, 20));
  const skips = await store.listContactEvents(LOC, r.results[0].contactId, { types: ["outreach_open_skipped"] });
  assert.equal(skips.length, 1);
  assert.equal(skips[0].data.reason, "model overloaded");
  // A held draft that exists is in the outbox for a person — not lost.
  settle({ status: "held", draftId: "d9", heldReason: "a person's call" });
  await new Promise((res) => setTimeout(res, 20));
  assert.equal((await store.listContactEvents(LOC, r.results[0].contactId, { types: ["outreach_open_skipped"] })).length, 1);
});

test("the 45 first texts a deploy dropped on 2026-10-05, imported before imports said openWith, can be sent by hand", async () => {
  const L = "loc-first-text-oct5";
  const asked = [];
  const router = createOutreachRouter({ resolveLocation: () => ({ locationId: L, client: ghlClient() }),
    firstTouch: async (a) => { asked.push(a); return { job: { id: `j-${asked.length}` } }; } });
  const batch = await batchWith("Autopilot · Whatcom, WA", [
    { key: "dropped", listingCount: 3, hook: { address: "12026 Shuksan Rim Dr, Glacier, WA", dom: 80, county: "Whatcom", city: "Glacier", yearBuilt: 1978, lotSize: 40000 } },
  ], L);
  // The old build's import event: no openWith on it (nothing else here texts them).
  const r = await router.importAgents({ locationId: L, client: ghlClient(), agentKeys: ["dropped"], batchId: batch.id, dryRun: false, applyTag: false });
  const contactId = r.results[0].contactId;
  assert.equal((await store.listContactEvents(L, contactId, { types: ["import"] }))[0].data.openWith, undefined);
  const auto = await router.retryFirstTexts({ locationId: L, client: ghlClient(), now: Date.now() + 3 * 3600000 });
  assert.equal(auto.retried, 0, "the sweep's own retry never guesses at an old import");

  asked.length = 0;
  const dry = await router.retryFirstTexts({ locationId: L, client: ghlClient(), dryRun: true, minAgeMs: 0, autopilotSince: "2026-01-01T00:00:00Z" });
  assert.equal(asked.length, 0, "a dry run drafts nothing");
  assert.deepEqual(dry.results.map((x) => [x.would, x.county]), [["send", "Whatcom"]]);
  await router.retryFirstTexts({ locationId: L, client: ghlClient(), minAgeMs: 0, autopilotSince: "2026-01-01T00:00:00Z" });
  assert.equal(asked.length, 1);
  assert.equal(asked[0].hook.yearBuilt, 1978, "the house details come from the agent's row, not just the address");
  assert.equal(asked[0].hook.listingCount, 3);
});

/* ---------- agents nobody ever texted (2026-10-15) ---------- */

// The funnel review: new-agent supply fell from 125 a day to 2. Agents we
// imported (an older flow, or already in GHL) whom nobody ever texted are
// still out there, and a pull that sees them again finds their listing.
test("an imported agent nobody ever texted, seen again by a pull, gets the first text — only with the switch on, and never one with a thread", async () => {
  const L = "loc-never-texted";
  const asked = [];
  const router = createOutreachRouter({ resolveLocation: () => ({ locationId: L, client: ghlClient() }),
    firstTouch: async (a) => { asked.push(a); return { job: { id: `j-nt-${asked.length}` } }; } });
  const keys = ["quiet", "talked", "tagged", "threaded", "drafted", "pulsed", "other"];
  const batch = await batchWith("Autopilot · Pierce, WA", keys.map((key, i) => ({ key,
    hook: { address: `${10 + i} Cedar St, Tacoma, WA`, county: "Pierce", city: "Tacoma", ...(key === "quiet" ? { turnkey: true } : {}) } })), L);
  for (const key of keys) await store.setOutreachAgentStatus(L, batch.id, key, { status: "imported", contactId: `c-nt-${key}`, importedAt: new Date().toISOString() });
  const row = await store.getOutreachAgent(L, batch.id, "threaded");
  await store.upsertOutreachAgents(L, batch.id, [{ agentKey: "threaded", doc: { ...row.doc, ghl: { lastMessageAt: new Date().toISOString() } } }]);
  const at = new Date().toISOString();
  await store.appendContactEvents(L, "c-nt-talked", [{ type: "text_summary", party: "agent", at, data: { inbound: "not now" }, dedupeKey: "nt-talked" }]);
  await store.appendContactEvents(L, "c-nt-tagged", [{ type: "tag_added", party: "agent", at, data: { tag: "agent-outreach" }, dedupeKey: "nt-tagged" }]);
  await store.appendContactEvents(L, "c-nt-pulsed", [{ type: "agent_pulse_texted", party: "agent", at, data: {}, dedupeKey: "nt-pulsed" }]);
  await store.appendContactEvents(L, "c-nt-other", [{ type: "tag_added", party: "agent", at, data: { tag: "agent-outreach-cedar-fixers" }, dedupeKey: "nt-other" }]);
  await store.createReplyDraft({ locationId: L, contactId: "c-nt-drafted", status: "dismissed", channel: "sms", reply: "Hi", outbound: { kind: "agent_pulse" }, updatedAt: at });

  assert.equal((await router.retryFirstTexts({ locationId: L, client: ghlClient() })).retried, 0, "off by default");
  const dry = await router.retryFirstTexts({ locationId: L, client: ghlClient(), neverTexted: true, dryRun: true });
  assert.deepEqual(dry.results.map((r) => r.contactId).sort(), ["c-nt-other", "c-nt-quiet"], "a batch tag isn't the workflow's trigger tag");
  assert.equal(asked.length, 0, "a dry run texts nobody");

  const stale = await router.retryFirstTexts({ locationId: L, client: ghlClient(), neverTexted: true, now: Date.now() + 4 * 86400000 });
  assert.equal(stale.retried, 0, "not seen by a pull in the last three days");
  const one = await router.retryFirstTexts({ locationId: L, client: ghlClient(), neverTexted: true, limit: 1 });
  assert.equal(one.retried, 1, "inside the day's room");
  assert.equal(one.neverTexted, 1);
  await router.retryFirstTexts({ locationId: L, client: ghlClient(), neverTexted: true });
  await router.retryFirstTexts({ locationId: L, client: ghlClient(), neverTexted: true });
  assert.deepEqual(asked.map((a) => a.contactId).sort(), ["c-nt-other", "c-nt-quiet"], "each once: the claim stops a second run starting another");
  const claim = await store.listContactEvents(L, "c-nt-quiet", { types: ["outreach_open_queued"] });
  assert.equal(claim.length, 1);
  // Dropped by a deploy before any draft: the lost path sends it later.
  asked.length = 0;
  await router.retryFirstTexts({ locationId: L, client: ghlClient(), now: Date.now() + 3 * 3600000 });
  assert.deepEqual(asked.map((a) => a.contactId).sort(), ["c-nt-other", "c-nt-quiet"]);
  const q = asked.find((a) => a.contactId === "c-nt-quiet");
  assert.equal(q.hook.address, "10 Cedar St, Tacoma, WA", "their listing from the latest pull");
  assert.equal(q.hook.county, "Pierce");
  assert.equal(q.hook.turnkey, true);
  assert.equal(normalizeOutreachAutopilot({}).neverTexted.enabled, false);
  assert.equal(normalizeOutreachAutopilot({ neverTexted: { enabled: true } }).neverTexted.enabled, true);
});

/* ---------- the sweep ---------- */

function sweepFake(rows) {
  return {
    cursors: new Map(),
    async listOutreachAgents() { return rows; },
    async listOutreachPulls() { return []; },
    async getJobCursor(l, n) { return this.cursors.get(`${l}|${n}`) || null; },
    async setJobCursor(l, n, v) { this.cursors.set(`${l}|${n}`, v); return v; },
  };
}
const ranked = Array.from({ length: 12 }, (_, i) => ({
  agentKey: `k${i}`, status: "new", contactId: null,
  doc: { name: `k${i}`, phone: `206555040${String(i).padStart(2, "0")}`, distressedCount: 12 - i, distressRule: "cut-or-old", listingCount: 1, hook: { priceCut: true, address: `${i} St`, score: 50, price: 400000 }, ghl: {} },
}));

test("with room for 5 more machine texts today, the sweep creates 5 agents, not 100 it can't text", async () => {
  _resetJobs();
  let seen = null;
  let retriedWith = null;
  const deps = {
    runPull: async () => ({ batchId: "b1", warnings: [] }),
    importAgents: async (a) => { seen = a; return { results: [], imported: 0 }; },
    firstTextRoom: async () => 7,
    retryFirstTexts: async ({ limit }) => { retriedWith = limit; return { retried: 2, opened: 2 }; },
  };
  const job = startOutreachSweep({ locationId: "loc-room", client: {}, store: sweepFake(ranked), deps,
    saved: { outreachAutopilot: { enabled: true, dailyCap: 100, firstTouch: "app" } } });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(job.status, "done", job.error);
  assert.equal(retriedWith, 7, "yesterday's first texts that didn't go are tried first");
  assert.equal(job.retried, 2);
  assert.equal(seen.createLimit, 5, "the day's number comes down to the room that's left");
  assert.equal(seen.openWith, "app");
  assert.equal(seen.enrollWorkflowId, null, "nobody goes into a GHL workflow");
  assert.ok(job.warnings.some((w) => /room for 5 first texts today/.test(w)), job.warnings.join(" · "));
});

test("the sweep hands its never-texted switch to the retry, and counts them inside the day's room", async () => {
  _resetJobs();
  let asked = null;
  let seen = null;
  const deps = {
    runPull: async () => ({ batchId: "b1", warnings: [] }),
    importAgents: async (a) => { seen = a; return { results: [], imported: 0 }; },
    firstTextRoom: async () => 7,
    retryFirstTexts: async (a) => { asked = a; return { retried: 3, opened: 3, neverTexted: 2 }; },
  };
  const store = sweepFake(ranked);
  const job = startOutreachSweep({ locationId: "loc-nt-sweep", client: {}, store, deps,
    saved: { outreachAutopilot: { enabled: true, dailyCap: 100, firstTouch: "app", neverTexted: { enabled: true } } } });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(job.status, "done", job.error);
  assert.equal(asked.neverTexted, true);
  assert.equal(job.neverTexted, 2);
  assert.equal(seen.createLimit, 4, "the room left after them");
  const last = store.cursors.get("loc-nt-sweep|outreach")?.doc?.last;
  assert.equal(last?.neverTexted, 2, "on the cursor, for the supply line");
});

test("with no room left today, the sweep doesn't pull or create anyone", async () => {
  _resetJobs();
  let pulled = false;
  const deps = {
    runPull: async () => { pulled = true; return { batchId: "b1", warnings: [] }; },
    importAgents: async () => { throw new Error("should not import"); },
    firstTextRoom: async () => 0,
    retryFirstTexts: async () => { throw new Error("no room to retry either"); },
  };
  const job = startOutreachSweep({ locationId: "loc-full", client: {}, store: sweepFake(ranked), deps,
    saved: { outreachAutopilot: { enabled: true, dailyCap: 100, firstTouch: "app" } } });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(job.status, "done", job.error);
  assert.equal(pulled, false, "no RentCast request spent on a day with no room");
});

test("a dry run reads the room but texts nobody", async () => {
  _resetJobs();
  let retried = false;
  let seen = null;
  const deps = {
    runPull: async () => ({ batchId: "b1", warnings: [] }),
    importAgents: async (a) => { seen = a; return { results: [], dryRun: true }; },
    firstTextRoom: async () => 3,
    retryFirstTexts: async () => { retried = true; return { retried: 0 }; },
  };
  startOutreachSweep({ locationId: "loc-dry", client: {}, store: sweepFake(ranked), deps, dryRun: true,
    saved: { outreachAutopilot: { enabled: true, dailyCap: 100, firstTouch: "app" } } });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(retried, false);
  assert.equal(seen.createLimit, 3);
});

// Since 2026-10-17 Matt's own texts go as written and do ask for other
// fixers (plain-outreach.test.mjs); this is the model's first text.
test("a first text the model writes asks one question and leaves their other fixers for their answer — the fixers line cost 12 points of replies", () => {
  const t = ask({ county: "King", examples: PLAIN_DEFAULT_OPENER_EXAMPLES });
  const rules = t.split("HOW MATT WRITES")[0];
  assert.doesNotMatch(rules, /That line is required|END with one short line|other fixers on their radar/);
  assert.match(rules, /At most two short sentences/);
  assert.match(rules, /don't ask about their other fixers or other houses in this text/);
  assert.match(rules, /Name no county and no region/);
  const fill = (x) => x.replace("{first}", "Dana").replace("{street}", "14820 SE 172nd St").replace("{town}", "Renton").replace("{county}", "King");
  for (const x of PLAIN_DEFAULT_OPENER_EXAMPLES) {
    assert.doesNotMatch(x, /other fixers|anything else that needs work|all ears/i, x);
    assert.equal((x.match(/\?/g) || []).length, 1, `one question: ${x}`);
    assert.ok(fill(x).length <= 140, `about 120 characters filled in: ${fill(x).length}`);
  }
});

test("a turnkey seat's first text says it looks finished and asks, once, whether they see ones that need work", () => {
  const t = ask({ county: "King", examples: DEFAULT_OPENER_EXAMPLES, turnkey: true });
  assert.match(t, /THIS LISTING LOOKS FINISHED: don't ask about it as if it were a fixer/);
  assert.match(t, /Say it looks nicely done and ask whether they ever get ones that need work\. That is your one question/);
  assert.doesNotMatch(t, /other fixers carry/);
});

test("an agent answering one of the new short first texts is answering us, though it never says 'came across your listing'", async () => {
  const stamp = new Date(Date.now() - 60 * 60000).toISOString().slice(0, 16).replace("T", " ");
  const ours = "Hey Dana, saw 12 Elm St come up. I flip a few houses a year. Is this one a project?";
  const store = { listReplyDrafts: async () => [{ id: "d1", contactId: "c1", status: "sent", sentText: ours, outbound: { kind: "outreach_open" } }] };
  const thread = (us) => `[${stamp}] US sms: ${us}\n[${stamp}] THEM sms: It's for sale`;
  assert.equal(await lastLineIsOurFirstText({ store, locationId: "L", contactId: "c1", transcript: thread(`${ours} No worries if not can stop`) }), true, "GHL's stop line on the end");
  assert.equal(await lastLineIsOurFirstText({ store, locationId: "L", contactId: "c1", transcript: thread("Following up on the offer we sent.") }), false, "another text of ours isn't the first one");
  assert.equal(await lastLineIsOurFirstText({ store: { listReplyDrafts: async () => [] }, locationId: "L", contactId: "c1",
    transcript: thread("Hi, came across your listing at 12 Elm St. Is it a bit of a project?") }), true, "the GHL workflow's template still counts");
  const notOpen = { listReplyDrafts: async () => [{ id: "d2", contactId: "c1", status: "sent", sentText: ours, outbound: { kind: "agent_pulse" } }] };
  assert.equal(await lastLineIsOurFirstText({ store: notOpen, locationId: "L", contactId: "c1", transcript: thread(ours) }), false, "only the first text");
});

/* ---------- the plain first text (2026-10-16) ---------- */

test("a first text a person is waiting on is drafted directly, not through the Batch API", async () => {
  const saved = { aiApiKey: "test-key", conversationAi: { enabled: true, ai: { batchMachineDrafts: true }, parties: { agent: { outreach: { enabled: true } } } },
    outreachAutopilot: { opener: { mode: "ai" } } };
  const client = { call: async () => ({}) };
  for (const [direct, contactId] of [[true, "c-direct"], [false, "c-batched"]]) {
    const seen = [];
    const { job, skipped } = await startProactive({ client, locationId: "loc-first-text-direct", saved, store, contactId, kind: "outreach_open",
      subject: { address: "4 Alder St, Kent, WA", county: "King", ...(direct ? { direct: true } : {}) },
      deps: { draft: async (a) => { seen.push(a.batch); return { reply: "Hi Dana, does your listing on Alder St need much work?", summary: "s", confidence: "high", needsHuman: false }; } } });
    assert.ok(job, skipped);
    for (let i = 0; i < 100 && !["done", "held", "error"].includes(job.status); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(seen.length, job.error || job.heldReason);
    assert.equal(seen.every((b) => (b === null) === direct), true, direct ? "no batcher" : "the batcher, as before");
  }
});

test("the first text names the street the way a person would, without the house number", () => {
  assert.equal(streetName("48 Wren Ct, Oak Harbor, WA"), "Wren Ct");
  assert.equal(streetName("1911 9th Ave W, Seattle, WA 98119"), "9th Ave W");
  assert.equal(streetName("12345 Sw Harbor Way"), "SW Harbor Way", "directions as people write them");
  assert.equal(streetName("12026-B Shuksan Rim Dr #4, Glacier, WA"), "Shuksan Rim Dr", "no unit either");
  assert.equal(streetName("4521 S 128th St Unit 2"), "S 128th St");
  assert.equal(streetName("N Fern Rd, Lynden"), "N Fern Rd");
  assert.equal(streetName("123"), "");
});

test("first texts you held are written again in the plain voice: put aside as never sent, and started again about the same listing", async () => {
  const L = "loc-first-text-restyle";
  const asked = [];
  const router = createOutreachRouter({ resolveLocation: () => ({ locationId: L, client: ghlClient() }),
    firstTouch: async (a) => { asked.push(a); return { job: { id: `j-restyle-${asked.length}` } }; } });
  const batch = await batchWith("Autopilot · Island, WA", [
    { key: "held", hook: { address: "77 Cedar Ln, Oak Harbor, WA", county: "Island", city: "Oak Harbor", yearBuilt: 1962 } },
    { key: "finished", hook: { address: "9 Bay View Ct, Coupeville, WA", county: "Island", city: "Coupeville", turnkey: true } },
    { key: "texted", hook: { address: "3 Pier St, Langley, WA", county: "Island", city: "Langley" } },
    { key: "other", hook: { address: "5 Fir St, Clinton, WA", county: "Island", city: "Clinton" } },
  ], L);
  const r = await router.importAgents({ locationId: L, client: ghlClient(), agentKeys: ["held", "finished", "texted", "other"], batchId: batch.id, dryRun: false, applyTag: false, openWith: "app" });
  const [held, finished, texted, other] = r.results.map((x) => x.contactId);
  asked.length = 0;
  const heldDraft = (contactId, address, flags = ["held by you"], extra = {}) => store.createReplyDraft({ locationId: L, contactId, status: "draft", channel: "sms",
    reply: "Hi Dana, your listing dates back to the 60s, always curious what's behind those walls. Project or pretty turnkey?", flags,
    outbound: { kind: "outreach_open", address, county: "Island", ...extra }, updatedAt: new Date().toISOString() });
  const a = await heldDraft(held, "77 Cedar Ln, Oak Harbor, WA");
  const b = await heldDraft(finished, "9 Bay View Ct, Coupeville, WA", ["held by you"], { turnkey: true });
  const c = await heldDraft(texted, "3 Pier St, Langley, WA");
  await store.appendContactEvents(L, texted, [{ type: "outreach_sent", party: "agent", at: new Date().toISOString(), data: {}, dedupeKey: "sent-restyle" }]);
  const d = await heldDraft(other, "5 Fir St, Clinton, WA", ["a person's call — waiting for you"]);

  const dry = await router.restyleFirstTexts({ locationId: L, client: ghlClient(), since: "2026-01-01T00:00:00Z", dryRun: true });
  assert.equal(asked.length, 0, "a dry run drafts nothing");
  assert.deepEqual(dry.results.filter((x) => x.would).map((x) => x.contactId).sort(), [held, finished].sort());
  assert.equal(dry.results.find((x) => x.contactId === texted).skipped, "already texted");
  assert.equal((await store.getReplyDraft(a.id)).status, "draft");

  const live = await router.restyleFirstTexts({ locationId: L, client: ghlClient(), since: "2026-01-01T00:00:00Z" });
  assert.equal(live.restarted, 2);
  const again = asked.find((x) => x.contactId === held);
  assert.equal(again.hook.address, "77 Cedar Ln, Oak Harbor, WA", "the same listing");
  assert.equal(again.hook.city, "Oak Harbor");
  assert.equal(again.hook.county, "Island");
  assert.equal(asked.find((x) => x.contactId === finished).hook.turnkey, true, "a turnkey seat stays one");
  assert.ok(asked.every((x) => x.direct === true), "drafted directly: you're waiting on these");
  const put = await store.getReplyDraft(a.id);
  assert.equal(put.status, "dismissed");
  assert.equal(put.dismissedBy, "restyle", "not you binning the words");
  assert.ok(put.flags.includes("restyled — not sent"));
  assert.equal((await store.getReplyDraft(b.id)).status, "dismissed");
  assert.equal((await store.getReplyDraft(c.id)).status, "draft", "an agent we already texted keeps theirs");
  assert.equal((await store.getReplyDraft(d.id)).status, "draft", "a draft held for another reason is left alone");
  assert.equal(asked.some((x) => x.contactId === other || x.contactId === texted), false);

  // A restart drops the new one before it's drafted: the lost path finds it.
  asked.length = 0;
  const lost = await router.retryFirstTexts({ locationId: L, client: ghlClient(), now: Date.now() + 3 * 3600000 });
  assert.deepEqual(lost.results.filter((x) => x.lost).map((x) => x.contactId).sort(), [held, finished].sort());
});
