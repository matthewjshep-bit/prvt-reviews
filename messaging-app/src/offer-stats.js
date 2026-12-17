// offer-stats.js — how many offers went out and how many were answered, for
// the Results page. Pure, so the count is tested without the page.

import { effectiveStatus } from "@shared/offer-status.js";
import { wasSent } from "@shared/offer-stage.js";

const ANSWERED = new Set(["countered", "passed", "accepted"]);

/**
 * offerStats(book, { now }) → { recent, sent, replied, replyRate }
 *   book       the offers, annotated by current-offer.js: drafts and replaced rows don't count
 *   recent     offers made in the last 30 days
 *   replyRate  whole percent of what was sent that came back with an answer
 *              of any kind; null when nothing was sent
 *
 * Sent is the house rule, wasSent (RUNBOOK "Counting what happened"): a house
 * we passed on before our number went was never in front of them (audit
 * 2026-12-05: 466 such rows read the rate as 35% for 64%). "No reply" counts
 * as sent and not answered, which is the point of tracking it separately.
 */
export function offerStats(book = [], { now = Date.now() } = {}) {
  const real = book.filter((o) => o.status !== "draft" && !o.supersededBy);
  const monthAgo = now - 30 * 86400000;
  const recent = real.filter((o) => new Date(o.createdAt || 0).getTime() >= monthAgo).length;
  const sentRows = real.filter(wasSent);
  const replied = sentRows.filter((o) => ANSWERED.has(effectiveStatus(o))).length;
  return { recent, sent: sentRows.length, replied, replyRate: sentRows.length ? Math.round((replied / sentRows.length) * 100) : null };
}
