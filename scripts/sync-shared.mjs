// sync-shared.mjs — copy the canonical shared/*.js modules into each backend so
// they deploy self-contained.
//
// Why: the services deploy in isolated contexts — the broker installs npm deps
// only in ghl-broker/, and cardgen builds from a Docker context that does NOT
// include the sibling shared/ dir. So we vendor a copy into each service where
// its own node_modules resolve.
//
// shared/ (repo root) stays the SOURCE OF TRUTH — the frontend imports it via
// the @shared Vite alias. Edit there, then run `node scripts/sync-shared.mjs`.
//
// Each target only receives the files it actually imports. A data file a
// module reads beside itself (us-counties.json) is listed too and copied
// as-is, without the banner, so it still parses.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const srcDir = path.join(root, "shared");

const targets = [
  { dir: path.join(root, "cardgen", "shared"), files: ["template-schema.js", "bindings.js"] },
  // The Chrome extension that points the companion window at whoever is open
  // in GHL. Loaded unpacked from its folder, so it can't reach /shared.
  { dir: path.join(root, "companion-extension", "shared"), files: ["ghl-url.js"] },
  { dir: path.join(root, "ghl-broker", "shared"), files: ["letter-status.js", "flip-margin.js", "offer-calc.js", "offer-status.js", "offer-breakdown.js", "underwrite-model.js", "income-underwrite.js", "land-underwrite.js", "lot-underwrite.js", "lot-finder.js", "county-parcels.js", "county-builders.js", "luxury-buyers.js", "luxury-tracker.js", "rehab-catalog.js", "rehab-scope.js", "arv.js", "us-address.js", "contract-template.js", "comp-match.js", "buybox.js", "brand-mark.js", "wa-psa-template.js", "conversation-ai.js", "contact-record.js", "follow-up.js", "requote.js", "auto-accept.js", "funnel.js", "pipeline.js", "deal-feedback.js", "graduation.js", "booking.js", "blast-text.js", "ghl-mirror.js", "flow.js", "last-activity.js", "post-mortem.js", "autonomy.js", "dispo-regions.js", "buyer-score.js", "wa-city-coords.js", "digest.js", "conversation-audit.js", "held-underwrites.js", "coach.js", "promise-resolver.js", "thread-health.js", "buyer-pulse.js", "row-feedback.js", "current-offer.js", "ai-cost.js", "talked-to.js", "today-dismiss.js", "gmail.js", "showing.js", "deal-parties.js", "deal-checklist.js", "deal-access.js", "next-follow-up.js", "agent-pulse.js", "line.js", "off-market.js", "asset-type.js", "bot-hold.js", "deal-moments.js", "agent-focus.js", "paper-follows.js", "carrier-words.js", "underwrite-checks.js", "house-facts.js", "site-check.js", "same-side.js", "arv-checks.js", "rehab-checks.js", "self-contact.js", "desk.js", "call-list.js", "ghl-stages.js", "tiers.js", "tier-one.js", "contract-signed.js", "outreach-opener.js", "counter-hold.js", "buyer-touch.js", "flip-read.js", "lead-source.js", "contact-card.js", "offer-stage.js", "brush-offs.js", "promise-owed.js", "partner-terms.js", "mentioned-houses.js", "contact-email.js", "pre-contract.js", "number-stance.js", "calibration.js", "ghl-calls.js", "second-look.js", "stale-unsent.js", "listing-distress.js", "standard-texts.js", "follow-up-engine.js", "contact-deals.js", "hand-off.js", "ghl-pings.js", "deal-reply-match.js", "pass-note.js", "needs-matt.js", "slack-notify.js", "probate-notice.js", "gatekeeper.js", "gatekeeper-sequence.js", "investor-read.js", "investor-ratio.js", "kc-flip-ratios.js", "rehab-floor.js", "pricing-v2-settings.js", "price-engine.js", "price-scorecard.js", "thread-read.js", "walkaway.js", "opt-out.js", "reply-claims.js", "offer-raise.js", "offer-send-text.js", "money.js", "voice.js", "voice-score.js", "delivery.js", "outreach-scorecard.js", "check-in.js", "call-words.js", "machine-health.js", "underwrite-retry.js", "lane-breaker.js", "lane-holds.js", "paper-topics.js", "float-hold.js", "buyer-reply.js", "settings-secrets.js", "us-counties.js", "us-counties.json", "lost-by.js", "reply-outcomes.js", "needs-where.js", "our-word.js", "stranded-asks.js", "evidence-conflicts.js", "asked-already.js", "draft-lane.js", "reviewed-lessons.js", "nudge-receipt.js", "rehab-guide.js", "seller-leads.js", "visual-underwrite.js", "offer-type.js", "standing-lines.js"] },
];

const banner = "// AUTO-GENERATED COPY of /shared — do NOT edit here.\n// Edit /shared/<file> then run: node scripts/sync-shared.mjs\n\n";

for (const { dir, files } of targets) {
  fs.mkdirSync(dir, { recursive: true });
  for (const f of files) {
    const body = fs.readFileSync(path.join(srcDir, f), "utf8");
    fs.writeFileSync(path.join(dir, f), f.endsWith(".json") ? body : banner + body);
  }
  console.log(`synced ${files.length} file(s) → ${path.relative(root, dir)}`);
}
