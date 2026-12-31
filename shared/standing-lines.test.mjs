// standing-lines.test.mjs: Matt's own answers to the questions that stay his.
import test from "node:test";
import assert from "node:assert/strict";
import { STANDING_LINES, STANDING_LINE_DEFAULTS, STANDING_LINE_LABEL, STANDING_LINE_ABOUT, STANDING_LINE_MAX, normalizeStandingLines, standingKeysFor, answeredBy, standingLineFor } from "./standing-lines.js";
import { paperHoldFlags, PAPER_HOLD_PREFIX } from "./paper-topics.js";
import { WHOLESALE_ASK_FLAG, wholesaleFlags } from "./partner-terms.js";
import { normalizeConversationAi } from "./conversation-ai.js";

test("every standing line ships off, and one with no words can't be turned on", () => {
  const d = normalizeConversationAi({}).standingLines;
  assert.deepEqual(Object.keys(d), [...STANDING_LINES]);
  for (const key of STANDING_LINES) {
    assert.equal(d[key].enabled, false, key);
    assert.ok(STANDING_LINE_LABEL[key] && STANDING_LINE_ABOUT[key], key);
    assert.equal(STANDING_LINE_DEFAULTS[key].enabled, false, key);
  }
  assert.equal(d.wholesale.text, "", "whether we wholesale is his to word from scratch");
  const on = normalizeStandingLines({ wholesale: { enabled: true }, paper: { enabled: true, text: "   " }, listBack: { enabled: "true", text: "Sure" }, proofOfFunds: { enabled: true, text: "  Mine.\n Now. " } });
  assert.deepEqual([on.wholesale.enabled, on.paper.enabled, on.listBack.enabled], [false, false, false]);
  assert.deepEqual(on.proofOfFunds, { enabled: true, text: "Mine. Now." });
  assert.equal(normalizeStandingLines({ paper: { enabled: true, text: "x".repeat(900) } }).paper.text.length, STANDING_LINE_MAX);
  assert.deepEqual(standingLineFor({ proofOfFunds: { enabled: true, text: "Mine." } }, "proofOfFunds"), { key: "proofOfFunds", text: "Mine." });
  assert.equal(standingLineFor({ proofOfFunds: { enabled: false, text: "Mine." } }, "proofOfFunds"), null);
  assert.equal(standingLineFor(null, "paper"), null);
});

test("his first drafts carry no dollar sign, dash, exclamation mark, call or promise of a time", () => {
  for (const key of STANDING_LINES) {
    const t = STANDING_LINE_DEFAULTS[key].text;
    assert.doesNotMatch(t, /[$!—–]|\bcall\b|\bphone\b|\btoday\b|\btomorrow\b|\bcash\b|\bassign|\bwholesal/i, key);
    assert.ok(t.length <= 160, key);
  }
});

test("which question their text raises, and two questions at once are two", () => {
  assert.deepEqual(standingKeysFor({ paperTopics: ["proof of funds"] }), ["proofOfFunds"]);
  assert.deepEqual(standingKeysFor({ paperTopics: ["proof of funds", "the PSA"] }), ["paper"]);
  assert.deepEqual(standingKeysFor({ draft: { partnerTerms: { kind: "list_back" } } }), ["listBack"]);
  assert.deepEqual(standingKeysFor({ draft: { partnerTerms: { kind: "referral_fee" } } }), ["commission"]);
  assert.deepEqual(standingKeysFor({ draft: { partnerTerms: { kind: "co_wholesale" } } }), ["other"], "working deals together has no line");
  assert.deepEqual(standingKeysFor({ draft: { partnerTerms: { kind: "buyer_agent", kinds: ["buyer_agent"] } } }), [], "an offer to represent us is the bot's own yes");
  assert.deepEqual(standingKeysFor({ draft: { partnerTerms: { kind: "buyer_agent", kinds: ["buyer_agent", "referral_fee"] } } }), ["commission"], "a commission ask beside it is one question");
  assert.deepEqual(standingKeysFor({ draft: { partnerTerms: { kind: "list_back", kinds: ["list_back", "investor_buyer"] } } }), ["listBack", "other"]);
  assert.equal(standingLineFor({ other: { enabled: true, text: "x" } }, "other"), null, "no line is ever kept under that name");
  assert.deepEqual(standingKeysFor({ draft: { asksWholesale: { phrase: "wholesale" } }, paperTopics: ["proof of funds"] }), ["wholesale", "proofOfFunds"]);
  assert.deepEqual(standingKeysFor({ afterPass: true }), ["afterPass"]);
  assert.deepEqual(standingKeysFor({}), []);
});

test("a line answers only its own hold, read off the real flags", () => {
  const paper = paperHoldFlags({ reply: "Sure thing.", inbound: "Can you send proof of funds?" })[0];
  assert.ok(paper.startsWith(PAPER_HOLD_PREFIX));
  const asked = wholesaleFlags({ reply: "ok", asked: { phrase: "wholesale" } })[0];
  assert.equal(asked, WHOLESALE_ASK_FLAG);
  const denial = wholesaleFlags({ reply: "No, we're not wholesalers, we close ourselves." }).find((f) => f !== WHOLESALE_ASK_FLAG);
  assert.ok(denial, "the denial flag exists");
  const terms = "they asked about a list-back — partner terms are yours to answer";
  const number = "the draft names $500,000, which is not in the offer book";
  assert.deepEqual(["proofOfFunds", "paper", "commission", "listBack", "wholesale", "afterPass"].map((k) => answeredBy(k, paper)), [true, true, false, false, false, false]);
  assert.deepEqual(["proofOfFunds", "commission", "listBack", "wholesale"].map((k) => answeredBy(k, terms)), [false, true, true, false]);
  assert.deepEqual(["paper", "listBack", "wholesale"].map((k) => answeredBy(k, asked)), [false, false, true]);
  assert.equal(answeredBy("wholesale", denial), true, "his own answer may say what the bot's may not");
  for (const k of STANDING_LINES) assert.equal(answeredBy(k, number), false, `${k} never answers a made-up number`);
});
