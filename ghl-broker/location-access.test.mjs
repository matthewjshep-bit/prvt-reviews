// location-access.test.mjs — a location with a key refuses a request without
// it (audit 2026-12-10 CG-1). Run with: node --test ghl-broker/location-access.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { makeResolveLocation } from "./location-access.js";

const tokens = { "loc-keyed": "pit-a", "loc-open": "pit-b" };
const resolveLocation = makeResolveLocation({
  getTokenFor: (loc) => tokens[loc] || "",
  keys: { "loc-keyed": "s3cret-key" },
  makeClient: (token) => ({ token }),
});
const status = (req) => { try { resolveLocation(req); return 200; } catch (e) { return e.http; } };

test("a location with a key configured refuses a request that leaves the key off", () => {
  assert.equal(status({ query: { location_id: "loc-keyed" } }), 403);
  assert.equal(status({ query: { location_id: "loc-keyed", location_key: "wrong" } }), 403);
  assert.equal(status({ query: {}, body: { location_id: "loc-keyed", location_key: "s3cret-ke" } }), 403);
});

test("the right key, in the query or the body, lets the request through", () => {
  assert.deepEqual(resolveLocation({ query: { location_id: "loc-keyed", location_key: "s3cret-key" } }), { locationId: "loc-keyed", client: { token: "pit-a" } });
  assert.equal(resolveLocation({ query: {}, body: { location_id: "loc-keyed", location_key: "s3cret-key" } }).locationId, "loc-keyed");
});

test("a location with no key needs none; one with no token, or none named, is refused", () => {
  assert.equal(status({ query: { location_id: "loc-open" } }), 200);
  assert.equal(status({ query: { location_id: "loc-unknown" } }), 403);
  assert.equal(status({ query: {} }), 400);
});
