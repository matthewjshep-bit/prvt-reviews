import fs from "fs";
import path from "path";
import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FreshLink, freshLinkLine } from "../DataroomModal.jsx";
import { commitWarning } from "../deal-words.js";

// 2026-12-16 audit (DEAL-9): picking a buyer to make them a link could text
// them in the same press. Names and numbers are invented.
const item = (over = {}) => ({ name: "Oak Tran", phone: "+15555550100", url: "https://example.test/d/abc", ...over });

test("making a buyer's link shows the text and doesn't say anything was sent", () => {
  const made = item({ sendResult: { dryRun: true, preview: { message: "Here's the page for the house." } } });
  expect(freshLinkLine(made)).toBe(null);
  const html = renderToStaticMarkup(<FreshLink item={made} onSend={() => {}} onDismiss={() => {}} />);
  expect(html).toContain("own link is ready");
  expect(html).toContain("Here&#x27;s the page for the house.");
  expect(html).toContain("Send text");
  expect(html).not.toContain("Texted to");
});

test("only Send text can text a buyer their link, and it says when texts are off", () => {
  expect(freshLinkLine(item({ sendResult: { sent: true } })).text).toContain("Texted to");
  expect(freshLinkLine(item({ asked: true, sendResult: { dryRun: true } }))).toMatchObject({ tone: "error", text: expect.stringContaining("nothing was sent") });
  // One live send in the page, behind that button.
  const src = fs.readFileSync(path.join(__dirname, "..", "DataroomModal.jsx"), "utf8");
  expect(src.match(/dryRun: false/g)).toHaveLength(1);
  expect(src.slice(src.indexOf("async function sendFresh"), src.indexOf("async function reissue"))).toContain("dryRun: false");
});

// DEAL-8: a small dropdown moved the deal, stopped its texts and drafted a
// contract with no question asked.
test("marking a buyer as buying it first says what that will do, and only what it will do", () => {
  expect(commitWarning({ name: "Oak Tran", stage: "under_contract", paperwork: true }))
    .toBe("Make Oak Tran the buyer?\n\nThis stops new deal texts, moves the deal to Buyer found and drafts the assignment.");
  expect(commitWarning({ name: "Oak Tran", stage: "assigned", paperwork: false })).toBe("Make Oak Tran the buyer?\n\nThis stops new deal texts.");
});
