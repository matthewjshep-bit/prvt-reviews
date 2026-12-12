# ShepFlips 2.0 | Operator roadmap

The first release should let Matt decide what to do about a specific house without reconstructing the conversation across tabs. Measure success by assignment profit per human hour, with completed deals as the unit of analysis. Track agent wholesale and direct-to-owner luxury separately.

## Open the preview

From messaging-app run `npm run dev` and open /v2.html, or run `node build-desk.mjs` and open dist/ShepFlips.html offline. The five cases are synthetic. Try saving a draft, reviewing it, undoing it and changing lanes. Refresh clears decisions. The selected lane survives where local storage is available. Keep the preview out of production builds.

## Ownership and sequencing

Codex owns the isolated UI, data mapping and validation. Claude's conversation-to-offer branch owns reply rules, Needs Matt eligibility and underwriting behavior. Compare both branches against a common release before integrating. Preserve the existing app and its GHL links.

1. **Before live data** — Verify tenant authentication on private reads and writes in staging. Require denial for missing or mismatched credentials. Confirm GHL embeds and jobs work with authorized sessions. Keep production access changes separate from the UI rollout.
2. **Observe** — Map existing offers, deals, owner replies and held buyer responses into a read-only desk. Reconcile every row against Offers, Deals and Luxury including cases that have no offer. Show data age and failed loads. Never display an empty queue as success when a source failed.
3. **Review** — Add an Inbox link with thread evidence, last human decision and the reason for a hold. Preserve prominent Offers and Deals shortcuts. Keep Luxury buyers first. Test two homes from one agent, one house from two agents, a corrected street number, and a live negotiation after a manual GHL response.
4. **Compare** — Replay underwriting using only data available at decision time. Separate ARV error, repair error, fee policy and provider failure. Compare new pricing in shadow mode on unseen properties. Five historic wins cannot establish a new live multiplier. Track lookup reuse, spend and time to a credible offer.
5. **Learn** — Log suggested and chosen actions, reason, lane and later outcome. Review proposed changes on held-out conversations before promoting them. Reject regressions in opt-outs, unsupported promises, money commitments and lane separation. Provide rollback by policy version.
6. **Expand** — Expose automation status, last successful run, blocked reason and cost. Add relationships and intelligence as detail views. Connect reviewed decisions to existing commands only after idempotency, current evidence and permissions checks. Never treat saving a draft as delivery.

## Acceptance measures

Compare weekly cohorts by lane and show denominators. Count distinct opportunities with an eligible offer delivered, the share needing human edits, overdue commitments, duplicates, provider cost per eligible offer, and net assignment proceeds after direct costs per logged operator hour. Report missing hours or amounts as unknown. Track offers to contracts and contracts to funded assignments after the cohort has matured. Keep contact opt-outs and wrong-property actions visible independently of conversion.
