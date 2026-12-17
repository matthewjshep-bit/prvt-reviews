// price-gap-report.mjs — where the machine's numbers and Matt's part ways:
// worth, work, or what we choose to pay. Offline only: it reads saved offers
// from disk and has no network code.
//
//   node scripts/price-gap-report.mjs --from <offers.json | a folder of offer files> [--from …] [--line 70]
//
// Prints counts, percents and dollars. No addresses, names, phones or emails.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pairOf, gapSummary, median } from "../shared/price-gap.js";
import { houseKey } from "../shared/current-offer.js";
import { priceHouse, normalizePricingV2 } from "../shared/price-engine.js";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = (name) => process.argv.flatMap((a, i) => (a === name ? [process.argv[i + 1]] : []));
const from = args("--from");
if (!from.length) { console.error("give it saved offers: --from <file or folder>"); process.exit(2); }
const line = (Number(args("--line")[0]) || 70) / 100;
const read = (f) => { const j = JSON.parse(fs.readFileSync(f, "utf8")); return Array.isArray(j) ? j : Array.isArray(j.offers) ? j.offers : j.offer ? [j.offer] : j.id ? [j] : Object.values(j); };
const byId = new Map();
for (const f of from) for (const p of fs.statSync(f).isDirectory() ? fs.readdirSync(f).filter((x) => x.endsWith(".json")).map((x) => path.join(f, x)) : [f]) for (const o of read(p)) if (o?.id) byId.set(o.id, o);

// One pair a house: the last one he touched.
const pairs = new Map();
for (const o of [...byId.values()].sort((a, b) => String(a.updatedAt || a.createdAt).localeCompare(String(b.updatedAt || b.createdAt)))) {
  const p = pairOf(o);
  if (p) pairs.set(`${p.by}|${houseKey(o.address) || o.id}`, p);
}
const pct = (x) => (x == null ? "–" : `${x > 0 ? "+" : ""}${Math.round(x * 100)}%`);
const k = (x) => (x == null ? "–" : `$${Math.round(x / 1000)}k`);
const show = (name, s) => {
  console.log(`\n${name}: ${s.n} houses${s.skipped ? ` (${s.skipped} left out: a figure is missing or a typo)` : ""}`);
  if (!s.n) return;
  console.log(`   machine's number against his: ${pct(s.pct)} (median)`);
  console.log(`   he kept the ARV on ${s.same.arv}, the rehab on ${s.same.rehab}, both on ${s.same.both}: not counted as agreement`);
  console.log(`   ARV, where he changed it (${s.arv.n}):   off by ${pct(s.arv.off)?.replace("+", "")}, leaning ${pct(s.arv.bias)}; high on ${s.arv.high}`);
  console.log(`   rehab, where he changed it (${s.rehab.n}): off by ${pct(s.rehab.off)?.replace("+", "")}, leaning ${pct(s.rehab.bias)}; low on ${s.rehab.low}`);
  console.log(`   dollars each part moved the number (median): ARV ${k(s.parts.arv)} · rehab ${k(s.parts.rehab)} · policy ${k(s.parts.policy)}`);
  console.log(`   the biggest part was: ARV ${s.mostly.arv} · rehab ${s.mostly.rehab} · policy ${s.mostly.policy} · no real gap ${s.mostly.none}`);
};
const all = [...pairs.values()];
console.log(`${byId.size} offers read. Both sides are read at one ${Math.round(line * 100)}% line.`);
show("Before the engine (the old machine's number, then his)", gapSummary(all.filter((p) => p.by === "old"), { line }));
show("The offer engine (its number, then his)", gapSummary(all.filter((p) => p.by === "engine"), { line }));

/* Against people who paid: the buyers' own ARV and rehab, and the contracts that closed. */
const golden = JSON.parse(fs.readFileSync(path.join(root, "shared", "fixtures", "price-golden.json"), "utf8"));
const off = (xs) => `${pct(median(xs))} (n ${xs.length}, high on ${xs.filter((x) => x > 0).length})`;
const both = (f) => golden.deals.filter((d) => d.buyers && f(d) > 0);
console.log(`\nMatt's own figures against the buyers' on ${golden.deals.filter((d) => d.buyers).length} deals (${golden.asOf})`);
console.log(`   his ARV:   ${off(both((d) => d.buyers.arv).map((d) => d.matt.arv / d.buyers.arv - 1))}`);
console.log(`   his rehab: ${off(both((d) => d.buyers.rehab).map((d) => d.matt.rehab / d.buyers.rehab - 1))}`);
const settings = normalizePricingV2({});
const SURE = { arvConfidence: 0.9, comps: [{ renovated: true }, { renovated: true }, { renovated: true }] };
const won = golden.deals.filter((d) => d.outcome === "won" && d.contract > 0).map((d) => {
  const v = priceHouse({ sqft: d.sqft || 0, yearBuilt: d.yearBuilt || 0, zip: d.zip || "", bricked: { arv: d.matt.arv, ...SURE } }, settings);
  const atHis = line * d.matt.arv - d.matt.rehab - settings.minFee;
  return { total: v.walkAway - d.contract, rehab: v.walkAway - atHis, policy: atHis - d.contract, contract: d.contract };
});
console.log(`\nThe deals that closed, priced again on his ARV (${won.length})`);
console.log(`   engine walk-away against the contract: ${pct(median(won.map((w) => w.total / w.contract)))}; it reaches ${won.filter((w) => w.total >= 0).length} of ${won.length}`);
console.log(`   of that, our rehab floor: ${k(median(won.map((w) => w.rehab)))} · the ${Math.round(line * 100)}% line and $${settings.minFee / 1000}k fee: ${k(median(won.map((w) => w.policy)))} (median)`);
