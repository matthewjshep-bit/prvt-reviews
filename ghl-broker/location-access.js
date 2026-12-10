// location-access.js — who may call the API for a location (moved out of
// broker.js 2026-12-10 so it can be tested; the rules are unchanged).
//
// A request names its location (location_id). The location must have a GHL
// token here, and when GHL_LOCATION_KEYS holds a key for it, the request must
// carry that key (location_key). A location with no key entry needs none.

import crypto from "node:crypto";

function timingSafeEq(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

const refuse = (message, http) => Object.assign(new Error(message), { http });

/**
 * makeResolveLocation({ getTokenFor, keys, makeClient }) → resolveLocation(req) → { locationId, client }
 *
 * Throws 400 with no location, 403 for a location with no token, and 403 for
 * a missing or wrong key on a location that has one.
 */
export function makeResolveLocation({ getTokenFor, keys = {}, makeClient }) {
  return function resolveLocation(req) {
    const loc = req.query?.location_id || req.body?.location_id || "";
    if (!loc) throw refuse("missing location_id", 400);
    const token = getTokenFor(loc);
    // Unknown location — a token only exists for onboarded tenants, so this
    // also rejects spoofed IDs.
    if (!token) throw refuse("location not permitted", 403);
    const requiredKey = keys[loc];
    if (requiredKey) {
      const got = req.query?.location_key || req.body?.location_key || "";
      if (!timingSafeEq(got, requiredKey)) throw refuse("bad or missing location key", 403);
    }
    return { locationId: loc, client: makeClient(token) };
  };
}
