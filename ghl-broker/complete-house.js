// complete-house.js: "819 S Rose St" → "819 S Rose St, Seattle, WA 98108".
//
// Agents text a street and no town, and a draft without one can't be looked at
// (visual-underwrite.js). The county-fed Census file lists every house in the
// state with that number and street: one is the house; several, the one in a
// town this agent already works in. Still more than one, or none: left as typed.
import { addressKey, parseUsAddress, sameStreetLoose } from "./shared/us-address.js";
import { housesOnStreet } from "./geocode.js";
import { knownAddressesFor } from "./auto-underwrite.js";
import { getContact as ghlGetContact } from "./ghl.js";

const town = (a) => String(parseUsAddress(a).city || "").trim().toLowerCase();
// One house with its town and state. We also hold lists ("819 S Rose St, 828 S Rose St, …").
const oneWholeAddress = (a) => { const p = parseUsAddress(a); return Boolean(p.houseNo && p.state && /^[a-z]/i.test(p.city) && String(a).split(",").filter((x) => /^\s*\d+\s+\S*[a-z]/i.test(x)).length === 1); };
const MAX_TOWNS = 6;
const MISS_MS = 24 * 3600 * 1000;
const misses = new Map(); // asked and not settled: not again for a day

/** completeHouse({ raw, known, city, state, houses }) → full address | "". Pure but for `houses`. */
export async function completeHouse({ raw, known: all = [], city = "", state = "", houses = housesOnStreet }) {
  const known = all.filter(oneWholeAddress);
  const p = parseUsAddress(raw);
  if (!p.houseNo || p.city || p.zip) return "";
  const held = [...new Map(known.filter((a) => sameStreetLoose(a, raw) && town(a)).map((a) => [town(a), a])).values()];
  if (held.length === 1) return held[0];
  const states = new Set([p.state || state, ...(p.state ? [] : known.map((a) => parseUsAddress(a).state))].filter(Boolean));
  const street = String(raw).split(",")[0].trim();
  const found = [];
  for (const st of states.size ? states : ["WA", "OR"]) found.push(...await houses(`${street}, ${st}`));
  // "2614 S 54th", no "St": Census only finds that one with a town beside it.
  if (!found.some((a) => sameStreetLoose(a, raw))) {
    const near = [...new Map([...(city && states.size ? [[city, [...states][0]]] : []), ...known.map((a) => [parseUsAddress(a).city, parseUsAddress(a).state])]
      .filter(([c, st]) => c && st).map(([c, st]) => [`${c}, ${st}`.toLowerCase(), `${c}, ${st}`])).values()].slice(0, MAX_TOWNS);
    found.push(...(await Promise.all(near.map((t) => houses(`${street}, ${t}`)))).flat());
  }
  const hits = [...new Map(found.filter((a) => sameStreetLoose(a, raw)).map((a) => [addressKey(a), a])).values()];
  if (hits.length === 1) return hits[0];
  const towns = new Set([...known.map(town), String(city).trim().toLowerCase()].filter(Boolean));
  const theirs = hits.filter((a) => towns.has(town(a)));
  return theirs.length === 1 ? theirs[0] : "";
}

/** completeFor({ client, store, locationId, offer }) → full address | "", from what we know about its agent. */
export async function completeFor({ client, store, locationId, offer, deps = {}, now = Date.now() }) {
  const missKey = `${offer.id}|${offer.address}`;
  if (now - (misses.get(missKey) || 0) < MISS_MS) return "";
  const contact = offer.contactId ? await (deps.getContact || ((id) => ghlGetContact(client, id)))(offer.contactId).catch(() => null) : null;
  const known = await knownAddressesFor({ store, locationId, contactId: offer.contactId });
  const full = await completeHouse({ raw: offer.address, known, city: contact?.city, state: parseUsAddress(`1 A St, X, ${contact?.state || ""}`).state, houses: deps.houses });
  if (!full) misses.set(missKey, now);
  return full;
}
