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
// Being reworded on their own branches (Settings, the bot's playbooks, the
// lessons); take each off this list as it lands.
const PENDING = ["SettingsView.jsx", "ConversationPlaybooks.jsx", "LessonsView.jsx"];
// Comments may say what a page was called; text on a screen or in Slack may not.
const said = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[\s;{}(,])\/\/.*$/gm, "$1");

test("nothing on screen or in Slack points at a page that was renamed", () => {
  const bad = [...files("messaging-app/src"), ...files("shared"), ...files("ghl-broker")]
    .filter((f) => !PENDING.includes(path.basename(f)))
    .filter((f) => /(Autopilot|More|Machine|Autopilot settings) (→|&rarr;|->) ?[A-Z]/.test(said(fs.readFileSync(path.join(root, f), "utf8"))));
  expect(bad).toEqual([]);
});
