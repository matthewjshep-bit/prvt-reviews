// shared-copies.test.mjs — every file in ghl-broker/shared is a synced copy
// of /shared (2026-12-05 audit A13).
//
// us-counties.js and its data file were written straight into the broker's
// vendored folder in August: no /shared source and not in
// scripts/sync-shared.mjs, so CI's "copies are in sync" check (sync, then
// git diff) never looked at them. It checks the files git tracks there, the
// ones that deploy and that CI's check covers, so a Finder .DS_Store or an
// editor's swap file on Matt's Mac can't turn it red. No network, no port.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const vendored = path.join(here, "shared");
const source = path.join(root, "shared");
const syncScript = fs.readFileSync(path.join(root, "scripts", "sync-shared.mjs"), "utf8");
const BANNER = /^\/\/ AUTO-GENERATED COPY of \/shared[^\n]*\n\/\/ Edit \/shared\/[^\n]*\n\n/;

test("a file hand-written in the broker's shared folder fails, so the next sync can't skip or lose it", () => {
  const files = execFileSync("git", ["ls-files", "--", "ghl-broker/shared"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
    .map((f) => path.relative(vendored, path.join(root, f)));
  assert.ok(files.length > 0);
  for (const f of files) {
    assert.ok(fs.existsSync(path.join(source, f)), `${f} has a source in /shared`);
    assert.ok(syncScript.includes(`"${f}"`), `${f} is in scripts/sync-shared.mjs`);
    const copy = fs.readFileSync(path.join(vendored, f), "utf8");
    const src = fs.readFileSync(path.join(source, f), "utf8");
    if (f.endsWith(".js")) {
      assert.match(copy, BANNER, `${f} carries the do-not-edit banner`);
      assert.equal(copy.replace(BANNER, ""), src, `${f} is the /shared file, word for word`);
    } else {
      assert.equal(copy, src, `${f} is the /shared file, byte for byte`);
    }
  }
});
