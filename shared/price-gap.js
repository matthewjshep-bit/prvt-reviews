// price-gap.js — why a machine's number and a person's number on one house
// differ, in dollars: what the house is worth, what the work costs, or what
// we choose to pay for it (2026-12-12).
//
// "The engine is 33% low" says nothing about what to fix. One house, two
// numbers: the ARVs agreed within 1%, and the gap was a heavier rehab, a 70%
// line against 75, and grade B's cut. The first is a valuation to check. The
// other two are Matt's choices, and no comps work will move them.
//
//   gap = line × (their ARV − his ARV)      valuation: the ARV
//       − (their rehab − his rehab)          valuation: the rehab
//       − (what theirs keeps − what his keeps)   policy
//
// What a number keeps is the room between it and line × ARV − rehab: the fee,
// a cap at the list or the seller's number, grade B's cut, or a line above
// this one (then it's negative). The three parts always add up to the gap.
// One fixed line for both, so his 75% reads as policy and not as a better ARV.
//
// Reports only: nothing here prices a house or changes a setting. Pure.

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const sane = (r) => r && num(r.arv) >= 20000 && num(r.arv) < 2e7 && num(r.rehab) != null && num(r.rehab) >= 0 && num(r.rehab) < num(r.arv) * 1.5 && num(r.number) > 0;

/** priceGap({ machine, matt, line }) → { gap, arv, rehab, policy, pct } | null. Each side { arv, rehab, number }; `pct` is the gap over his number. */
export function priceGap({ machine = null, matt = null, line = 0.7 } = {}) {
  if (!sane(machine) || !sane(matt) || !(line > 0 && line <= 1)) return null;
  const keeps = (r) => line * Number(r.arv) - Number(r.rehab) - Number(r.number);
  const gap = Number(machine.number) - Number(matt.number);
  const arv = line * (Number(machine.arv) - Number(matt.arv));
  const rehab = -(Number(machine.rehab) - Number(matt.rehab));
  const policy = keeps(matt) - keeps(machine);
  return { gap: Math.round(gap), arv: Math.round(arv), rehab: Math.round(rehab), policy: Math.round(policy), pct: gap / Number(matt.number) };
}

/** median of the finite values, the mean of the middle two on an even count; null on none. */
export function median(list = []) {
  const s = list.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * gapSummary(pairs, { line }) → {
 *   n, skipped,
 *   same: { arv, rehab, both }          he left the machine's figure as it was: no evidence it was right
 *   arv:   { n, off, high, share }      of the ones he changed: median size, how many ran high
 *   rehab: { n, off, low }              … and how many ran low
 *   parts: { arv, rehab, policy }       median dollars (size) each part moved the number
 *   mostly: { arv, rehab, policy, none } how many houses each part explains the most of
 * }
 *
 * A figure he kept is counted apart, never as agreement: on an engine draft
 * published as it stood, his ARV is the engine's ARV (audit 2026-12-10, U1).
 */
export function gapSummary(pairs = [], { line = 0.7 } = {}) {
  const rows = [];
  let skipped = 0;
  for (const p of pairs) {
    const g = priceGap({ machine: p.machine, matt: p.matt, line });
    if (!g) { skipped++; continue; }
    const near = (a, b) => Math.abs(Number(a) - Number(b)) < 1;
    rows.push({ ...p, g, keptArv: near(p.machine.arv, p.matt.arv), keptRehab: near(p.machine.rehab, p.matt.rehab) });
  }
  const arvs = rows.filter((r) => !r.keptArv).map((r) => r.machine.arv / r.matt.arv - 1);
  const rehabs = rows.filter((r) => !r.keptRehab && r.matt.rehab > 0).map((r) => r.machine.rehab / r.matt.rehab - 1);
  const mostly = { arv: 0, rehab: 0, policy: 0, none: 0 };
  for (const { g } of rows) {
    const top = ["arv", "rehab", "policy"].sort((a, b) => Math.abs(g[b]) - Math.abs(g[a]))[0];
    mostly[Math.abs(g[top]) < 1000 ? "none" : top]++;
  }
  const size = (k) => median(rows.map((r) => Math.abs(r.g[k])));
  return {
    n: rows.length, skipped,
    same: { arv: rows.filter((r) => r.keptArv).length, rehab: rows.filter((r) => r.keptRehab).length, both: rows.filter((r) => r.keptArv && r.keptRehab).length },
    arv: { n: arvs.length, off: median(arvs.map(Math.abs)), bias: median(arvs), high: arvs.filter((x) => x > 0).length },
    rehab: { n: rehabs.length, off: median(rehabs.map(Math.abs)), bias: median(rehabs), low: rehabs.filter((x) => x < 0).length },
    pct: median(rows.map((r) => r.g.pct)),
    parts: { arv: size("arv"), rehab: size("rehab"), policy: size("policy") },
    mostly,
  };
}

/**
 * pairOf(offer) → { by, machine, matt } | null — the machine's read on an offer
 * row and the number a person put on it. `by`: "engine" (the offer engine) or
 * "old" (the machine before it, read off the row's first hand revision).
 */
export function pairOf(o = null) {
  if (!o?.autoUnderwrite || !(num(o.cashAmount) > 0)) return null;
  const mine = (o.revisions || []).filter((r) => r?.by === "you");
  if (!mine.length && !o.approved?.by) return null;
  const i = o.calc?.inputs || {};
  const matt = { arv: num(i.arv), rehab: num(i.repairs) ?? 0, number: num(o.cashAmount) };
  const e = [o.pricing, o.draft?.engine, o.snapshot?.engine].find((x) => num(x?.arv) > 0);
  // The first number the engine stood behind: on grade B, the one it opens at.
  if (e) return { by: "engine", grade: e.grade || "", machine: { arv: num(e.arv), rehab: num(e.rehab) ?? 0, number: num(e.gradeB?.open) || num(e.open) }, matt };
  if (!mine.length) return null;
  const was = (key, now) => { const r = mine.find((x) => Array.isArray(x[key])); return r ? num(r[key][0]) : now; };
  return { by: "old", grade: "", machine: { arv: was("arv", matt.arv), rehab: was("repairs", matt.rehab) ?? 0, number: num(mine[0].from) }, matt };
}
