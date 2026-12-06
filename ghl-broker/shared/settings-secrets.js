// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// settings-secrets.js — the API keys a location's settings hold, and the one
// way to take them off a copy (audit DM-7, 2026-12-05).
//
// GET /api/offers/settings masks exactly these. An offer's calc.settings is a
// copy of the settings it was priced with, and offers written before this
// fix carry every key in it. So: an answer to the browser takes them off any
// calc.settings it holds, a new or re-priced offer is stored without them,
// and a re-price takes its keys from today's saved settings, never from the
// offer. Stored documents are not rewritten; reads only.
//
// The keys are top-level settings fields (shared/offer-calc.js
// DEFAULT_OFFER_SETTINGS). None sits inside company, psa, conversationAi or
// pricingV2. Pure, no I/O.

export const SECRET_SETTINGS_FIELDS = Object.freeze([
  "aiApiKey", "apifyToken", "brickedApiKey", "compsApiKey", "rentcastApiKey",
  "googleApiKey", "captureToken", "githubToken", "slackBotToken", "tracerfyApiKey",
]);

const isPlain = (v) => {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

const hasSecrets = (settings) => isPlain(settings) && SECRET_SETTINGS_FIELDS.some((k) => k in settings);

/** withoutSecrets(settings) → a copy with no key field at all; anything not an object as is. */
export function withoutSecrets(settings) {
  if (!isPlain(settings)) return settings;
  const out = { ...settings };
  for (const k of SECRET_SETTINGS_FIELDS) delete out[k];
  return out;
}

/**
 * pricingSettings(saved, override) → the settings an offer is priced with.
 * The override (the editor's form, or an offer's own calc.settings on a
 * re-price) wins as before, except on the keys: those come from the saved
 * settings only, so a stale key on an old offer, or a blank from a form that
 * never saw it, can't stand in for today's.
 */
export function pricingSettings(saved, override) {
  return { ...(saved || {}), ...(withoutSecrets(override) || {}) };
}

/**
 * scrubOfferSecrets(body) → the body with the keys taken off every
 * calc.settings in it, at any depth (an offer, a list of them, a row beside
 * another). Copy on write: what holds no key comes back as the same object,
 * and the caller's objects (a stored document, a cached list) are never
 * changed.
 */
export function scrubOfferSecrets(body, depth = 0) {
  if (depth > 12 || body === null || typeof body !== "object") return body;
  if (Array.isArray(body)) {
    let out = null;
    for (let i = 0; i < body.length; i++) {
      const next = scrubOfferSecrets(body[i], depth + 1);
      if (next !== body[i]) { out ??= body.slice(); out[i] = next; }
    }
    return out || body;
  }
  if (!isPlain(body)) return body;
  let out = null;
  for (const [k, v] of Object.entries(body)) {
    const next = k === "calc" && isPlain(v) && hasSecrets(v.settings)
      ? { ...v, settings: withoutSecrets(v.settings) }
      : scrubOfferSecrets(v, depth + 1);
    if (next !== v) { out ??= { ...body }; out[k] = next; }
  }
  return out || body;
}
