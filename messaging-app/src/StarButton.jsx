// StarButton.jsx — the ★ on an offer. A star is Hot (Matt, 2026-12-17: "hard
// to sift through the offers … a star would serve the same purpose"): one tap
// does what the status menu's Hot item does, through the same call
// (api.js setOfferStatus, HOT_ON / HOT_OFF → PATCH /api/offers/:id/hot).
//
// So it is not only a bookmark. Starred, the offer reads Hot everywhere: once
// its number is approved the bot's push-to-paper texts ask the agent to write
// it up (shared/offer-status.js pushesToPaper), and the agent's GHL card and
// history move. Unstarring is "not hot anymore", which also cools an offer
// the app made hot by itself (a price agreed).
//
// Where Hot can't go there is no star: a deal, a finished or accepted offer,
// a replaced row (the status menu's own rule, ui.jsx StatusMenu).

import React from "react";
import { Star } from "lucide-react";
import { DEAD_STATUSES, effectiveStatus, isHot } from "@shared/offer-status.js";
import { HOT_ON, HOT_OFF } from "./api.js";

/** starOf(o) → { on, key } | null — `key` is what a press sends; null where Hot can't go. */
export function starOf(o) {
  if (!o || o.deal || o.supersededBy) return null;
  const status = effectiveStatus(o);
  if (DEAD_STATUSES.has(status) || status === "accepted") return null;
  const on = isHot(o);
  return { on, key: on ? HOT_OFF : HOT_ON };
}

/** pressStar(e, o, onToggle, { busy }) — the press: changes Hot, never opens the row under it. */
export function pressStar(e, o, onToggle, { busy = false } = {}) {
  e?.stopPropagation?.();
  e?.preventDefault?.();
  const s = starOf(o);
  if (!s || busy) return;
  onToggle?.(o, s.key);
}

const TITLE = "Star = Hot. Once the number is approved the bot asks them to write it up, and their GHL card moves.";

/** <StarButton offer onToggle busy size className /> — onToggle(offer, HOT_ON | HOT_OFF). */
export default function StarButton({ offer, onToggle, busy = false, size = 16, className = "" }) {
  const s = starOf(offer);
  if (!s) return null;
  const street = String(offer.address || "this offer").split(",")[0].trim();
  return (
    <button type="button" aria-pressed={s.on}
      className={`sf-star inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-400 hover:bg-amber-50 hover:text-amber-600 aria-pressed:text-amber-600 aria-busy:opacity-50 ${className}`} aria-busy={busy || undefined}
      aria-label={`${s.on ? "Unstar" : "Star"} ${street}`} title={s.on ? `Starred (Hot). Press to unstar. ${TITLE}` : TITLE}
      onClick={(e) => pressStar(e, offer, onToggle, { busy })}>
      <Star size={size} aria-hidden="true" fill={s.on ? "currentColor" : "none"} strokeWidth={s.on ? 1.5 : 2} />
    </button>
  );
}
