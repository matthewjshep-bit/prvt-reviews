// star-button.test.jsx — the ★ on an offer is Hot, one tap (Matt, 2026-12-17:
// "hard to sift through the offers … a star would serve the same purpose").
// Names invented.
import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import StarButton, { starOf, pressStar } from "../StarButton.jsx";
import { HOT_ON, HOT_OFF } from "../api.js";

const ago = (d) => new Date(Date.now() - d * 86400000).toISOString();
const sent = { id: "a", address: "12 Elm St, Kent, WA", status: "sent", sends: [{ ts: ago(2), results: { sms: { ok: true } } }] };
const hot = { ...sent, id: "b", hot: { at: ago(1), by: "operator" } };

test("a star is Hot: pressing it on an unstarred offer marks it Hot, and on a starred one takes Hot off", () => {
  expect(starOf(sent)).toEqual({ on: false, key: HOT_ON });
  expect(starOf(hot)).toEqual({ on: true, key: HOT_OFF });
  // An offer the app made hot by itself (a price agreed) reads starred too.
  expect(starOf({ ...sent, agreed: { amount: 300000, at: ago(1), via: "acceptance" } }).on).toBe(true);
});

test("there is no star where Hot can't go: a deal, a finished offer, an accepted one or a replaced one", () => {
  for (const o of [
    { ...sent, deal: { stage: "under_contract" } },
    { ...sent, status: "passed" }, { ...sent, status: "we_passed" }, { ...sent, status: "unavailable" }, { ...sent, status: "no_response" },
    { ...sent, status: "accepted" },
    { ...sent, supersededBy: { id: "z" } },
    null,
  ]) expect(starOf(o)).toBe(null);
  expect(renderToStaticMarkup(<StarButton offer={{ ...sent, status: "passed" }} onToggle={() => {}} />)).toBe("");
  // A draft can be starred: it is a house to keep an eye on.
  expect(starOf({ id: "d", address: "1 Birch Ln", status: "draft" })).toEqual({ on: false, key: HOT_ON });
});

test("the star says whether it's on and what pressing it does, for a screen reader too", () => {
  const off = renderToStaticMarkup(<StarButton offer={sent} onToggle={() => {}} />);
  expect(off).toContain('aria-pressed="false"');
  expect(off).toContain('aria-label="Star 12 Elm St"');
  expect(off).toMatch(/title="[^"]*write it up[^"]*"/);
  const on = renderToStaticMarkup(<StarButton offer={hot} onToggle={() => {}} />);
  expect(on).toContain('aria-pressed="true"');
  expect(on).toContain('aria-label="Unstar 12 Elm St"');
});

test("pressing the star changes Hot and doesn't open the row under it", () => {
  const calls = [];
  let stopped = 0;
  const e = { stopPropagation: () => { stopped += 1; }, preventDefault: () => {} };
  pressStar(e, sent, (o, key) => calls.push([o.id, key]));
  pressStar(e, hot, (o, key) => calls.push([o.id, key]));
  expect(calls).toEqual([["a", HOT_ON], ["b", HOT_OFF]]);
  expect(stopped).toBe(2);
  // Busy: a second press while the first is saving does nothing.
  pressStar(e, sent, (o, key) => calls.push([o.id, key]), { busy: true });
  expect(calls).toHaveLength(2);
});
