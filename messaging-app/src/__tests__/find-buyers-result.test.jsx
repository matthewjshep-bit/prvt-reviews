import { test, expect } from "vitest";
import { blastResultLine, pickFits, textConfirm } from "../MatchInvestorsModal.jsx";

// 2026-11-23 audit (D8): after a Find buyers send from the app the modal read
// 'Tagged undefined investors with ""', and a paused deal's reason was lost.

test("an app send says how many were queued, not undefined", () => {
  const line = blastResultLine({ ok: true, sendWith: "app", blastTag: "dispo-12-alder", queued: 4, drafted: 2, waiting: 1, dryRun: false });
  expect(line.text).not.toMatch(/undefined/);
  expect(line.text).toBe("4 deal texts queued, going out over the sending hours; 2 waiting for your Send in the side window for GoHighLevel; 1 of them held for a buyer's weekly limit.");
  expect(line.tone).toBe("ok");
});

test("a paused deal says why nothing went out", () => {
  const line = blastResultLine({ ok: true, sendWith: "app", blastTag: "", queued: 0, drafted: 0, dryRun: false, paused: { status: "soft_commit" }, reason: "a buyer is a soft commit on 12 Alder Ln" });
  expect(line.text).toBe("Nothing went out: a buyer is a soft commit on 12 Alder Ln.");
  expect(line.tone).toBe("warn");
});

test("a dry run says nothing was sent", () => {
  expect(blastResultLine({ ok: true, sendWith: "app", dryRun: true, queued: 0, drafted: 0 }).tone).toBe("warn");
  expect(blastResultLine({ error: "boom" })).toEqual({ text: "boom", tone: "error" });
});

test("select strong fits picks only the strong ones not already on the deal or already sent it", () => {
  const results = [
    { contactId: "a", fit: "strong" }, { contactId: "b", fit: "possible" }, { contactId: "c", fit: "strong" }, { contactId: "d", fit: "weak" },
  ];
  expect([...pickFits(results, { fit: "strong", existingIds: new Set(["c"]) })]).toEqual(["a"]);
  expect([...pickFits(results, { existingIds: new Set() })]).toEqual(["a", "b", "c", "d"]);
  expect([...pickFits(results, { fit: "strong", sentIds: new Set(["a"]) })]).toEqual(["c"]);
});

// 2026-12-16 audit (DEAL-7): the texts go to real people, so the question
// before them says how many, whether they go by themselves, and who already
// has the house.
test("before buyers are texted you're asked how many, and told whether the texts send themselves", () => {
  const address = "12 Alder Ln, Kent, WA 98030";
  expect(textConfirm({ address, n: 3, texts: { sendThemselves: true } })).toBe("Text 12 Alder Ln to 3 buyers?\n\nOne text each, spread over the sending hours.");
  expect(textConfirm({ address, n: 1, texts: { sendThemselves: false, reason: "sends are off on the broker (CARD_SENDS_ENABLED)" } }))
    .toBe("Text 12 Alder Ln to 1 buyer?\n\nIt waits as a draft for your Send: sends are off on the server.");
  expect(textConfirm({ address, n: 3, again: 2, texts: { sendThemselves: true } })).toContain("2 of them already got this house and would get it again.");
  // The broker's answer didn't arrive: both outcomes are said, neither promised.
  expect(textConfirm({ address, n: 3 })).toContain("or wait as drafts for your Send");
});

test("when nobody could be texted it says why they were left out, not that texts are off", () => {
  const skip = (reason) => ({ contactId: "x", status: "skipped", reason });
  const r = { ok: true, sendWith: "app", queued: 0, drafted: 0, dryRun: false, reason: "sends are off on the broker (CARD_SENDS_ENABLED)" };
  expect(blastResultLine({ ...r, rows: [skip("no phone, and email drafting is off"), skip("no phone, and email drafting is off")] }).text).toBe("Nothing went out: no phone number on file.");
  expect(blastResultLine({ ...r, rows: [skip("no phone, and email drafting is off"), skip("they opted out (text or email)")] }).text).toBe("Nothing went out: 1 no phone number on file, 1 they opted out (text or email).");
  expect(blastResultLine({ ...r, drafted: 2, rows: [skip("they opted out (text or email)")] }).text)
    .toBe("2 waiting for your Send in the side window for GoHighLevel (sends are off on the server); 1 left out: they opted out (text or email).");
});
