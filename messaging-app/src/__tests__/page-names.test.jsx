// page-names.test.jsx — no instruction sends anyone to a page that isn't
// there: "Autopilot →" and "More →" were names only someone who had used the
// app for months could follow (2026-12-16).
import { test, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const root = path.join(__dirname, "..", "..", "..");
const files = (dir) => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((f) =>
  f.isDirectory() ? (["node_modules", "__tests__", "shared"].includes(f.name) ? [] : files(path.join(dir, f.name)))
    : /\.(jsx?|mjs)$/.test(f.name) && !/\.test\./.test(f.name) ? [path.join(dir, f.name)] : []);
// Comments may say what a page was called; text on a screen or in Slack may not.
const said = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[\s;{}(,])\/\/.*$/gm, "$1");

test("nothing on screen or in Slack points at a page that was renamed", () => {
  const bad = [...files("messaging-app/src"), ...files("shared"), ...files("ghl-broker")]
    .filter((f) => /(Autopilot|More|Machine|Autopilot settings) (→|&rarr;|->) ?[A-Z]/.test(said(fs.readFileSync(path.join(root, f), "utf8"))));
  expect(bad).toEqual([]);
});

// Sections that moved out of Settings, tabs that were renamed, and the block
// the lessons used to sit in (2026-12-16).
test("no page points at a section, tab or block that has gone", () => {
  const gone = /Settings (→|&rarr;) ?(Agent Outreach|Dispositions|AI features|Auto-underwrite|Conversation AI|Luxury)|Offers (→|&rarr;) ?(Draft|New|Sent|Dead)\b|dashboard's Lessons|Reports (→|&rarr;) ?(Line|Flow|Funnel|Lessons)\b|Luxury (→|&rarr;) ?(Deals|Offers|Buyers|Owners)\b|the outreach page/;
  const bad = [...files("messaging-app/src"), ...files("shared")].filter((f) => gone.test(said(fs.readFileSync(path.join(root, f), "utf8"))));
  expect(bad).toEqual([]);
});
