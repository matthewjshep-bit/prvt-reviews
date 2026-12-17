// page-words.js — what the app's records say, in today's words, on screen only.
//
// The bot's held, skipped and released reasons, its gate flags and the
// pricing methods' names are part of what the bot decided and what its model
// reads, so they keep main's exact bytes (ghl-broker/gate-flag-words.test.mjs).
// Some name pages that were renamed on 2026-12-16; here they read as the pages
// are called now. Nothing here is saved or sent anywhere.

const PAGES = [
  [/Autopilot → Lots/g, "Luxury → Lot finder"],
  [/Settings → Agent Outreach/g, "Automation → Agent texts"],
  [/Settings → Dispositions/g, "Automation → Buyer texts"],
  [/Offers → Hot/g, "Offers → Needs you"],
  [/switched off on the Conversation AI page/g, "switched off on Automation"],
  [/the Conversation AI page/g, "Automation → Bot replies"],
];

/** pageWords("… (Autopilot → Lots: …)") → "… (Luxury → Lot finder: …)" */
export function pageWords(text) {
  let s = String(text ?? "");
  for (const [rx, to] of PAGES) s = s.replace(rx, to);
  return s;
}

// The four ways the calculator prices, as the offer form names them. The
// calculator's own labels (shared/offer-calc.js UNDERWRITE_MODES) stay as they were.
export const MODE_WORDS = {
  backstack: { label: "Full cost breakdown", hint: "ARV − selling costs − flip profit − repairs − holding − your fee" },
  lowball: { label: "Low opener", hint: "90% of ARV less about twice the repairs and your fee" },
  mao: { label: "Percent of ARV (standard)", hint: "Your percentage of ARV less repairs and your fee" },
  blended: { label: "Average of all three", hint: "The average of the three ways above" },
};
/** modeWords({ key, label, hint }) → the same mode, in the form's words. */
export const modeWords = (m) => ({ ...m, ...(MODE_WORDS[m?.key] || {}) });
