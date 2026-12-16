// UnderwriteStrip.jsx — the words for a running underwrite, read by the offer
// form (NewOffer.jsx). The strip that used them on the Offers page is gone
// (2026-12-16): what it makes is a row in the list, with its next step.

// Phase names the operator recognizes, not the ones the code uses.
export const PHASE = {
  queued: "Queued",
  extracting: "Reading the address",
  subject: "Reading the listing",
  comps: "Pulling comps",
  grading: "Sorting comps by condition",
  arv: "Deriving ARV",
  rehab: "Scanning listing photos",
  creating: "Building the offer",
};

export const LIVE = new Set(["queued", "running"]);
