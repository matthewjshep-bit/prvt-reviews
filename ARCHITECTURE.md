# Opportunity desk | Integration design

The preview is an independent React entry. Existing routes and server jobs remain unchanged. This map comes from source review, pending a live screen walkthrough.

| Responsibility | Existing source | Integration decision |
|---|---|---|
| Shell | messaging-app/src/app-nav.js and OfferApp.jsx | Keep Offers, Deals, Luxury, legacy redirects, companion mode and GHL context. A filter must never reroute an action. |
| Agent relationships | shared/agent-pulse.js and ghl-broker/broker.js | Show the workflow responsible for the next contact. Do not start another outreach timer. |
| Thread | ghl-broker/reply-agent.js and shared/deal-reply-match.js | Preserve ambiguous replies for review. Link to evidence with contact and property context. |
| Exceptions | shared/needs-matt.js, needs-where.js and messaging-app/src/needs-view.js | Reuse existing classifications. Keep per-contact totals distinct from property and task counts. Do not start a pass timer when viewing a row. |
| Offer and deal | ghl-broker/schema.pg.sql and shared/current-offer.js | Keep offer versions and current-row precedence. Include failed drafts separately from active numbers. |
| Pricing | shared/price-engine.js, underwrite-retry.js and lot-underwrite.js | Display evidence timestamps, assumptions and failures. A builder match is not a verified bid. |
| Learning | shared/reply-outcomes.js, coach.js and price-scorecard.js | Separate informative replies from contracts, realized fees and human overrides. Show policy version and review status. |

## Proposed read model

Use a durable opportunity ID scoped to the business location and acquisition episode. Keep a separate property ID and many contact roles. Associate offers, underwriting attempts, messages and closing outcomes by stable IDs. Never use the preview display name as a production key. Treat address normalization as a candidate match. Distinguish units, new sale episodes and conflicting parcels. Keep unassigned inquiries visible until identified.

A task carries a reason, linked evidence, next owner, due time, last verified update and resolution. Match tasks by opportunity plus source event plus action. An address correction invalidates prior pricing and document approval. A failed provider request is a technical hold. Only a verified delivery marks an offer sent. A human reply can resolve a specific task without dismissing unrelated asks.

Build the read model as a projection first. Compare counts against existing views before adding storage. Keep writes behind the existing server rules. Recheck latest version, lane, opt-out, human takeover and duplicate-send history at execution. A UI rollback should restore the legacy routes without migrating or deleting business records.
