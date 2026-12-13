import {letterStatus} from "@shared/letter-status.js";
// offer-tabs.js — the Offers page's tabs: the three stages of an offer as Matt
// drew them (2026-10-13), shared/offer-stage.js:
//
//   Draft      the written offer hasn't gone out yet — priced, held, or a
//              number we only texted. The last 14 days, newest first, and
//              any on Needs Matt (2026-12-10: 60 of 88 were a month old and
//              buried the week's); the rest under its Older chip, and the
//              machine's under Machine-made (once Other → AI review).
//   Sent       the written offer went out (2026-10-23: a texted number alone
//              no longer counts here; the GHL card still treats it as Offer Out)
//   Responded  Passed · Countered · 🔥 Hot · Accepted, one chip each
//
// Every current row is in exactly one stage (a Draft row past 14 days under
// Draft's Older chip). A row a newer one on the same house replaced
// (supersededBy) is in none; "All offers" still shows it.
// Off-market, no follow-up and Needs you stay under one "Other" menu — they
// cut across the stages rather than being one.
//
// Pure, so the tabs can be tested without the page.

import { offerStage, floatedAt, OFFER_STAGES, RESPONDED_SUBS } from "@shared/offer-stage.js";
import { isAiGenerated, offerHeat } from "@shared/offer-status.js";
import { isOffMarket } from "@shared/off-market.js";
import { pricedAt } from "@shared/current-offer.js";
import { needsFollowUp } from "./NextFollowUp.jsx";

const current = (o) => !o.supersededBy;
const stageOf = (o) => offerStage(o, { texted: false });
const DAY_MS = 86400000;
const ms = (t) => (t == null ? null : typeof t === "number" ? t : Date.parse(t) || null);

// The Draft tab's window: a draft priced, re-priced or floated in the last
// 14 days, or one on Needs Matt whatever its age (it's on Matt either way).
export const DRAFT_FRESH_DAYS = 14;
/**
 * When a draft last moved: its float, or its pricing (a send, a revision, a
 * re-quote, its making), whichever is newer. Pricing counts a held draft's
 * publish too: that keeps its createdAt and writes no revision, only the
 * status "new" (routes/offers.js promote), and Matt's approval of the number.
 * Other status changes don't count: a mark doesn't make an old row fresh.
 */
export function draftedAt(o) {
  const published = (o?.statusHistory || []).filter((h) => h?.status === "new").map((h) => ms(h.ts));
  const t = [
    ms(floatedAt(o)), pricedAt(o) || null, ...published,
    o?.status === "new" ? ms(o.statusAt) : null, ms(o?.approved?.at),
  ].filter((x) => x != null);
  return t.length ? Math.max(...t) : null;
}
const freshDraft = (o, now = Date.now()) => {
  if (o?.needsMatt) return true;
  if (o?.filedWith) return false;
  if (o?.deskActive) return true;
  const at = draftedAt(o);
  return at != null && now - at <= DRAFT_FRESH_DAYS * DAY_MS;
};
const inDraft = (o) => current(o) && stageOf(o).stage === "draft";
/** Every current row in the Draft stage, whatever its age: the KPI counts these. */
export const inDraftStage = inDraft;

export const TABS = OFFER_STAGES.map((s) => ({
  key: s.key, label: s.label,
  title: s.key === "draft" ? `${s.title} — the last ${DRAFT_FRESH_DAYS} days, and any on Needs Matt` : s.title,
  test: s.key === "draft" ? (o) => inDraft(o) && freshDraft(o) : (o) => current(o) && stageOf(o).stage === s.key,
}));

// Under Responded, one chip per answer.
export const SUBS = RESPONDED_SUBS.map((s) => ({
  key: s.key, label: s.label, title: s.title, parent: "responded",
  test: (o) => current(o) && stageOf(o).sub === s.key,
}));

// Under Draft: the machine's own drafts in the tab's window (they were Other →
// AI review, a fourth "price this" list; the key stays "ai" so an old link
// opens), and the drafts past the window, folded so they don't bury the week's.
export const DRAFT_SUBS = [
  { key: "ai", label: "Machine-made", parent: "draft", onlyWhenUsed: true,
    title: `Drafts the auto-underwrite made in the last ${DRAFT_FRESH_DAYS} days, or on Needs Matt: yours to price or pass. Older ones are under Older`,
    test: (o) => inDraft(o) && freshDraft(o) && isAiGenerated(o) },
  { key: "olddraft", label: `Older than ${DRAFT_FRESH_DAYS} days`, parent: "draft",
    title: `Drafts not touched in ${DRAFT_FRESH_DAYS} days that never went out`,
    test: (o) => inDraft(o) && !freshDraft(o) },
];

export const DESK_VIEWS = [
  { key:"letters", label:"Offer letters", test:o=>current(o)&&!!letterStatus(o) },
  ...["price","paper","yes"].map(kind=>({key:"needs-"+kind,label:({price:"Pricing",paper:"Paperwork",yes:"Approval"})[kind],
    test:o => current(o) && o.needsMatt?.kind===kind})),
  { key:"automatic", label:"Automated follow-up", test:o => current(o) && !o.deal && !o.needsMatt && o.nextFollowUp?.who === "machine" && !o.nextFollowUp.stale && !needsFollowUp(o) },
  { key:"focus", label:"Priority", test:o => o.deskRank != null },
  { key:"negotiating", label:"Negotiating", test:o => current(o) && !o.deal && ["hot","countered"].includes(stageOf(o).sub) },
  { key:"filed", label:"Draft archive", test:o => inDraft(o) && (o.filedWith || !freshDraft(o)) },
  { key:"duplicates", label:"Duplicate drafts", test:o => Boolean(o.filedWith) },
];
export const OTHER = [
  { key: "all", label: "All offers", test: () => true },
  { key: "offmarket", label: "Off-market", title: "Houses an agent brought us off the market",
    test: (o) => current(o) && o.status !== "draft" && isOffMarket(o) },
  { key: "nofollow", label: "No follow-up", title: "Live offers with nothing scheduled, or a follow-up that's overdue",
    test: (o) => needsFollowUp(o) },
  // GHL's Needs Matt stage, on the rows it is about (needs-view.js attaches
  // `needsMatt`). A filter, never the default: the pill's "Needs you" opens it.
  { key: "needs", label: "Needs you", title: "On GHL's Needs Matt stage: only you can do these", test: (o) => current(o) && Boolean(o.needsMatt), onlyWhenNeeds: true },
];

export const ALL_VIEWS = [...TABS, ...SUBS, ...DRAFT_SUBS, ...OTHER, ...DESK_VIEWS];
export const viewFor = (key) => ALL_VIEWS.find((v) => v.key === key) || TABS[0];
/** The stage tab a view sits under: a Responded chip lights Responded, a Draft chip Draft. */
export const tabOf = (key) => [...SUBS, ...DRAFT_SUBS].find((s) => s.key === key)?.parent || key;

// Open on Hot; when nothing is hot, on Draft — the ones to get out.
export function defaultTab(rows = []) {
  return rows.some(SUBS.find((s) => s.key === "hot").test) ? "hot" : "draft";
}

// How long an offer has waited for paper: since the float went out, or since
// we priced it when it was never floated.
export function waitingSince(o) {
  return ms(floatedAt(o)) ?? (pricedAt(o) || null);
}

// The order a view reads in until you click a column (the page's default,
// newest made first, stands in for "no column picked"). Display only: what
// is hot or on Needs Matt is decided elsewhere (offerHeat, needs-matt.js).
//   Draft  the newest draft first (draftedAt), its chips too (2026-12-10:
//          oldest first put month-old rows over the week's)
//   Hot    the newest heat first (audit 2026-12-05: most of the tab was
//          flags four to ten weeks old, sorted by when the offer was made)
//   Needs  the house the bot passes soonest first, then the longest waiting
const NEWEST_DRAFT = { key: "drafted", dir: "desc" };
const VIEW_SORTS = {
  automatic: { key:"next", dir:"asc" },
  focus: { key:"priority", dir:"asc" },
  draft: NEWEST_DRAFT, ai: NEWEST_DRAFT, olddraft: NEWEST_DRAFT,
  hot: { key: "heat", dir: "desc" },
  needs: { key: "needs", dir: "asc" },
};
export const defaultSortFor = (view) => VIEW_SORTS[view] || null;

/** When the offer went hot (offerHeat's `at`), epoch ms; null when it isn't, or has no time. */
export const heatedAt = (o) => ms(offerHeat(o)?.at);

// Past every pass time, so a need with none sorts after the ones that pass.
const NO_PASS = 1e14;
/**
 * needsOrder(o) → number | null — the Needs you sort: a price the bot will
 * pass (`passAt`) by when it passes, then the rest by when they landed on
 * the list (`landedAt`), oldest first. Null for a row not on the list.
 */
export function needsOrder(o) {
  const n = o?.needsMatt;
  if (!n) return null;
  const pass = ms(n.passAt);
  if (pass != null) return pass;
  const landed = ms(n.landedAt) ?? ms(n.at);
  return landed != null ? NO_PASS + landed : null;
}

// `drafted`: on the Draft tab and its chips, which read newest first by
// draftedAt, the age is that moment, so a re-quote over an old float reads
// "Priced 1d ago" where it sits, not "Floated 20d ago".
export function notSentAge(o, now = Date.now(), { drafted = false } = {}) {
  const float = ms(floatedAt(o));
  const at = drafted ? draftedAt(o) : waitingSince(o);
  if (at == null) return "";
  const days = Math.max(0, Math.floor((now - at) / 86400000));
  const when = days === 0 ? "today" : `${days}d ago`;
  return `${float != null && (!drafted || float >= at) ? "Floated" : "Priced"} ${when}`;
}
