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
// The bot's own decision words keep main's bytes, page names and all
// (ghl-broker/gate-flag-words.test.mjs); page-words.js turns them into today's
// names on screen, so it and they are left out here.
const PINNED = /\((Autopilot → Lots)(: the bot drafts, you send|\); yours to call)|\((Offers → Hot)\)|\((Settings → (Agent Outreach|Dispositions))\)/g;
const KEEPS_OLD_NAMES = ["messaging-app/src/page-words.js"];
const said = (src) => src.replace(PINNED, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[\s;{}(,])\/\/.*$/gm, "$1");

test("nothing on screen or in Slack points at a page that was renamed", () => {
  const bad = [...files("messaging-app/src"), ...files("shared"), ...files("ghl-broker")]
    .filter((f) => !KEEPS_OLD_NAMES.includes(f))
    .filter((f) => /(Autopilot|More|Machine|Autopilot settings) (→|&rarr;|->) ?[A-Z]/.test(said(fs.readFileSync(path.join(root, f), "utf8"))));
  expect(bad).toEqual([]);
});

// Sections that moved out of Settings, tabs that were renamed, and the block
// the lessons used to sit in (2026-12-16).
test("no page points at a section, tab or block that has gone", () => {
  const gone = /Settings (→|&rarr;) ?(Agent Outreach|Dispositions|AI features|Auto-underwrite|Conversation AI|Luxury)|Offers (→|&rarr;) ?(Draft|New|Sent|Dead)\b|dashboard's Lessons|Reports (→|&rarr;) ?(Line|Flow|Funnel|Lessons)\b|Luxury (→|&rarr;) ?(Deals|Offers|Buyers|Owners)\b|the outreach page/;
  const bad = [...files("messaging-app/src"), ...files("shared")].filter((f) => !KEEPS_OLD_NAMES.includes(f)).filter((f) => gone.test(said(fs.readFileSync(path.join(root, f), "utf8"))));
  expect(bad).toEqual([]);
});

// 2026-12-16 review #13: the More menu's "Companion window" is now "Side window for GoHighLevel", and
// four lines still sent people to a Companion window nothing on screen is called.
test("nothing on screen sends anyone to a Companion window", () => {
  const bad = [...files("messaging-app/src"), ...files("shared")].filter((f) => /Companion window/i.test(said(fs.readFileSync(path.join(root, f), "utf8"))));
  expect(bad).toEqual([]);
});

// 2026-12-16 review #14: Settings has closed groups now; the contract windows named sections it doesn't have.
test("the contract windows point at the Settings sections that are there", () => {
  const read = (f) => said(fs.readFileSync(path.join(root, "messaging-app/src", f), "utf8"));
  const bad = [...files("messaging-app/src"), ...files("shared")].filter((f) => /Settings (→|&rarr;) ?(Purchase (&amp;|&) sale|Assignment contract)/.test(said(fs.readFileSync(path.join(root, f), "utf8"))));
  expect(bad).toEqual([]);
  const settings = read("SettingsView.jsx");
  for (const [file, section] of [["PsaModal.jsx", "Washington purchase agreement"], ["ContractModal.jsx", "Purchase contract for other states"], ["AssignmentModal.jsx", "Assignment contract"]]) {
    expect(read(file), file).toContain(`Settings → Contracts → ${section}`);
    expect(settings, section).toContain(`>${section}</h3>`);
  }
  expect(settings).toContain('title="Contracts"');
});
