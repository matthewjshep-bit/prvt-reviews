// settings-changes.js — what a settings page changed, so a save writes that
// and nothing else (2026-12-16). The pages hide and fold most of what they
// carry, and a tab can sit open for days: sending the copy it loaded would put
// old switches back, owner texts and automatic pricing included.

const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** same(a, b) → equal by value; key order doesn't matter and a missing key equals undefined. */
export function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => same(a[k], b[k]));
}

/** changedKeys(loaded, edited) → the top-level keys whose value differs. */
export const changedKeys = (loaded = {}, edited = {}) =>
  [...new Set([...Object.keys(loaded), ...Object.keys(edited)])].filter((k) => !same(loaded[k], edited[k]));

/**
 * applyEdits(loaded, edited, stored) → `stored` with only what changed between
 * `loaded` and `edited` written over it. Objects go key by key; a list is one
 * value. With nothing edited it is `stored` itself.
 */
export function applyEdits(loaded, edited, stored) {
  if (same(loaded, edited)) return stored;
  if (!isObj(loaded) || !isObj(edited)) return edited;
  const out = isObj(stored) ? { ...stored } : {};
  for (const k of changedKeys(loaded, edited)) {
    const v = applyEdits(loaded[k], edited[k], out[k]);
    if (v === undefined) delete out[k]; else out[k] = v;
  }
  return out;
}
