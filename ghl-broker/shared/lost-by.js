// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// lost-by.js — the houses we lost, and how close we were (2026-12-05).
//
// The data was already stored and nothing read it: the price watch keeps what
// a house sold for after we offered (`priceWatch.sold`), a counter keeps the
// agent's number, and a counter filed as a pass keeps it in its note ("Their
// number ($X) is more than 10% over …"). Set against our number, they say
// whether we lose houses on price (many within 5–10%: money left at the
// walk-away) or on supply (most past 20%: the effort belongs in sourcing).
//
// A REPORT, like shared/funnel.js. It never moves the counter band, a price or
// a setting; Lessons shows it and nothing else reads it.
//
// Pure. It reads lean offer rows: the sale and the engine's walk-away ride on
// them as `soldAfter` and `engineWalkAway` (toListOffer), and a full document's
// `priceWatch.sold` and `pricing.walkAway` are read the same way.

import { effectiveStatus, DEAD_STATUSES } from "./offer-status.js";
import { wasSent, sentAt } from "./offer-stage.js";
import { houseKey, isDraftOffer, pricedAt } from "./current-offer.js";

const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0);
const ms = (v) => { const t = Date.parse(v || ""); return Number.isFinite(t) ? t : 0; };
const round1 = (n) => Math.round(n * 10) / 10;
const share = (k, n) => (n > 0 ? round1((k / n) * 100) : null);
// The middle value, or the middle of the two (as shared/price-scorecard.js).
const median = (a) => {
  const s = a.filter(Number.isFinite).sort((x, y) => x - y);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return round1(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2);
};

// "Their number ($612,500) is more than 10% over the most we'd pay …" — the
// note reply-agent.js files when it passes on a counter.
const THEIR_NUMBER_RX = /^\s*Their number \(\$\s?([\d,]+(?:\.\d+)?)\)/i;

/** theirNumberInNote(note) → the dollar figure a pass note opens with, or 0. */
export function theirNumberInNote(note) {
  const m = THEIR_NUMBER_RX.exec(String(note || ""));
  return m ? num(m[1].replace(/,/g, "")) : 0;
}

/** What the house sold for after we offered, from a lean row or a full document. */
const saleOf = (o) => {
  const s = o?.soldAfter || o?.priceWatch?.sold || null;
  return num(s?.price) ? { amount: num(s.price), at: ms(s.at) } : null;
};

// A row that keeps the house open: not dead, and either our number went out on
// it or the agent's number is on it. The bot files the agent's number as a
// counter even on a row whose number never went out (offer-stage.js), so a
// countered row is open whether or not it was sent. A row priced again that
// never went out and has nothing from the agent says nothing to them, and the
// review queue leaves old ones lying, so it does not hold a house open.
const keepsOpen = (o) => {
  const s = effectiveStatus(o);
  return !DEAD_STATUSES.has(s) && (wasSent(o) || s === "countered");
};

// The agent's own number on the house: the newest counter amount or pass-note
// figure across its rows, whichever was said last.
function agentsNumber(rows) {
  const said = [];
  for (const o of rows) {
    if (num(o.counter?.amount)) said.push({ amount: num(o.counter.amount), at: ms(o.counter.at), source: "counter" });
    for (const h of o.statusHistory || []) {
      if (h?.status === "countered" && num(h.amount)) said.push({ amount: num(h.amount), at: ms(h.ts), source: "counter" });
      const fromNote = theirNumberInNote(h?.note);
      if (fromNote) said.push({ amount: fromNote, at: ms(h.ts), source: "pass_note" });
    }
    const fromStatus = theirNumberInNote(o.statusNote);
    if (fromStatus) said.push({ amount: fromStatus, at: ms(o.statusAt), source: "pass_note" });
  }
  return said.sort((a, b) => b.at - a.at)[0] || null;
}

// Lost by a margin: theirs over ours by no more than `pct`. A house that went
// at or under our number was not lost on price and is counted in atOrUnder
// alone, so a sale far under ours never reads as a close miss.
const lostWithin = (pct) => (i) => i.gapPct > 0 && i.gapPct <= pct;

function summarize(items) {
  const n = items.length;
  const within5 = items.filter(lostWithin(5)).length;
  const within10 = items.filter(lostWithin(10)).length;
  return {
    n, within5, within10, within5Pct: share(within5, n), within10Pct: share(within10, n),
    medianGapPct: median(items.map((i) => i.gapPct)),
    // Went at or under our number: lost to something other than price.
    atOrUnder: items.filter((i) => i.gapPct <= 0).length,
  };
}

const groupBy = (items, key) => {
  const out = new Map();
  for (const i of items) {
    const k = key(i);
    if (!k) continue;
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(i);
  }
  return out;
};

/**
 * lostBy(offers) → { ...summary, sources, byMonth, byGrade, rows }
 *
 * One row per house we lost: our number went out on it, every offer on it
 * that went out ended dead (they passed, we passed, gone, no reply), and none
 * became a deal (a deal that fell through is the post-mortems'). A house is
 * still open, and not counted, while any row on it is not dead and either our
 * number went out on it or the agent's number is on it (a counter, sent or
 * not). A row priced again that never went out, with nothing from the agent,
 * does not hold it open. A house whose number never went out is not counted.
 *
 *   ours    the higher of the engine's walk-away (`oursIs: "walk_away"`) and
 *           the cash offer (`"offer"`), on the row whose number moved last: a
 *           hand revise keeps the engine's walk-away when it raises the offer
 *           over it, and then the offer is the most we were willing to pay
 *   theirs  what it sold for after we offered (`source: "sold"`), else the
 *           agent's own number: a counter (`"counter"`) or a pass note that
 *           opens "Their number ($X)" (`"pass_note"`), whichever came last
 *   gapPct  (theirs − ours) / ours, in percent; at or under 0 means it went
 *           for no more than ours
 *
 * A house with neither a sale nor a number of theirs is left out. The
 * summary: n; within5 / within10 (and their shares of n), the houses lost by
 * a margin, theirs over ours by no more than 5% / 10%; medianGapPct; and
 * atOrUnder, the houses that went at or under ours (in neither band). It is
 * given for all of them, by the month our number went out, and by the
 * engine's grade where the engine priced it. Rows come closest first.
 */
export function lostBy(offers = []) {
  const houses = new Map();
  for (const o of offers || []) {
    if (!o || isDraftOffer(o)) continue;
    const k = houseKey(o.address || "") || `id:${o.id}`;
    if (!houses.has(k)) houses.set(k, []);
    houses.get(k).push(o);
  }

  const items = [];
  for (const rows of houses.values()) {
    if (rows.some((o) => o.deal) || rows.some(keepsOpen)) continue;
    const out = rows.filter(wasSent);
    if (!out.length) continue;
    const last = [...out].sort((a, b) => pricedAt(b) - pricedAt(a))[0];
    const walk = num(last.engineWalkAway ?? last.pricing?.walkAway);
    const cash = num(last.cashAmount);
    const ours = Math.max(walk, cash);
    if (!ours) continue;
    const sold = rows.map(saleOf).filter(Boolean).sort((a, b) => b.at - a.at)[0] || null;
    const theirs = sold ? { ...sold, source: "sold" } : agentsNumber(out);
    if (!theirs) continue;
    const when = sentAt(last);
    items.push({
      id: last.id, ours, oursIs: walk && walk >= cash ? "walk_away" : "offer", theirs: theirs.amount, source: theirs.source,
      gapPct: round1(((theirs.amount - ours) / ours) * 100),
      month: when ? new Date(when).toISOString().slice(0, 7) : null,
      grade: (last.autoUnderwrite?.basis === "engine" ? last.autoUnderwrite.grade : null) || last.pricing?.grade || null,
    });
  }
  // Closest first, over or under.
  items.sort((a, b) => Math.abs(a.gapPct) - Math.abs(b.gapPct) || String(a.id).localeCompare(String(b.id)));

  const sources = { sold: 0, counter: 0, pass_note: 0 };
  for (const i of items) sources[i.source]++;
  return {
    ...summarize(items),
    sources,
    byMonth: [...groupBy(items, (i) => i.month).entries()].map(([month, list]) => ({ month, ...summarize(list) }))
      .sort((a, b) => a.month.localeCompare(b.month)),
    byGrade: [...groupBy(items, (i) => i.grade).entries()].map(([grade, list]) => ({ grade, ...summarize(list) }))
      .sort((a, b) => a.grade.localeCompare(b.grade)),
    rows: items,
  };
}
