# ShepFlips · From agent introduction to follow-up

June 12 through December 12, 2026 · Pacific time · Read-only audit and local integration review

**First priority — make every property accountable.** When an agent provides an address, the system should know what it owes, whether a price is defensible, which version actually went out and what will happen next. Keep the GoHighLevel offer form and companion workflow. Send Matt decisions that change a commitment, exceed a ceiling or involve unresolved risk.

## What the audit covers

The GoHighLevel index contained 12,452 headers. All 12,194 with last-message activity in the window had readable histories. The first pass fetched 7,222 histories and reused 4,972 whose activity matched the December 10 cache. A separate refresh was running at analysis time. Latest observed event in the communication sample was December 12 at 12:05 p.m. Pacific. Conversations that went quiet earlier in the six months are included.

| Records | Count |
|---|---:|
| SMS | 71,698 |
| Email events | 2,562 |
| Call events | 2,373 |
| Total | 76,633 |

I counted calls and emails as activity. Content analysis used SMS, without call audio or a complete email-body review. I deduplicated message IDs within threads, used rules for wording and address signals and reviewed 25 flagged contexts individually. Snapshot tags put 5,360 threads in agent outreach, 2,253 in buyers, 973 in lot owners and 3,608 in other. Roles can change. An absent user ID does not establish who wrote a message.

Offer comparisons use 1,095 saved records from December 10, supplemented by December 11–12 queue and pricing snapshots. 243 offer records have a successful channel result. That establishes a send record, not recipient delivery. Different analyses use different maturity cutoffs. Contact-level joins can include unrelated properties or channels. No raw conversations or customer identifiers are included here.

## 1 · Find more deals through existing agents

Of 362 first-seen street references introduced by inbound agent SMS in 245 threads, **171 came from just 54 repeat threads**. Across the 345 introductions old enough for seven days of offer history, 220 matched an offer record by contact and street. Of those, 51 had a successful send, 115 were recorded as our pass and 54 had another outcome. Investigate the 125 unmatched and 54 other records before assuming they are lost opportunities.

| Recontact after over seven quiet days | New street within 7 days | Also matched a new offer record within the next 7 days |
|---|---:|---:|
| Agent had previously introduced a street | 13 / 218 (6.0%) | 9 / 186 (4.8%) |
| No prior introduction observed | 77 / 4,823 (1.6%) | 54 / 4,588 (1.2%) |

These are sent or delivered app/workflow sourcing texts in existing threads without a user ID. Prior status uses only earlier messages. The longer observation window ends the outreach cohort November 26. Counts are touches, including repeat contacts. Street matching uses house number and street stem, missing some links and units and potentially merging different addresses. An introduction is a signal, not a verified net-new deal. Selection effects could explain some of the difference.

**Recommended experiment.** Reserve outreach capacity for prior sources and retain a separate RentCast discovery group. Deduplicate new listings against existing agents and parcels. Honor opt-outs, requested dates and channel restrictions. Compare similar agents randomly within each group. Measure verified fresh properties, qualified offers, contracts, gross profit, opt-outs and cost per qualified property per 100 eligible agents. Avoid optimizing for generic replies.

## 2 · Reduce repeat work and improve answers

GoHighLevel first shows a Needs Matt transition on October 22. There were 288 entries across 194 contacts, with 54 contacts entering more than once. Next observed exits were 158 warm, 54 hot, 46 Offer Out and one Contract Signed. Another 29 had no observed exit. A stage change cannot prove a message was delivered.

* 49 reentries followed an exit on the same opportunity within 24 hours. In 34, no SMS, email or call occurred between the two. Group by location, lane, opportunity, reason and evidence revision. Preserve the first deadline and reopen for changed evidence.
* The December 12 queue held 30 items. Thirteen concerned pricing, five delivery, ten waiting drafts, one apparent acceptance and one flagged send. Eighteen contacts persisted across three snapshots. Ten items were older than 72 hours. **Start machine triage on the 18 pricing and delivery items.** This is a workload estimate, not 18 approvals.
* 59 offers had been retired for missing a price, including 37 address-only records and 17 background-pricing holds. Of 56 with a week of observation, 30 contacts texted again. A stalled job needs recovery or a documented reason to close. A timeout alone says nothing about deal quality.
* Among 265 entries with 72 hours of observation, 39 had multiple street references in the preceding week. Keep an agent relationship record plus distinct property histories. If the house is ambiguous, ask which one before quoting.
* 170 entries had a nonfailed outbound text before exit or 72 hours. In 67 the first text described work in progress. Twenty-two repeated that language. In 28 of the 67, the next 72 hours from entry showed no successful offer log, plausible outbound price or send wording, email or call. These are review candidates. A promise needs a linked task, owner and deadline.

In the sampled conversations an agent had already ruled out price flexibility and got asked about it again. Another provided a timeline but got a generic pricing update. Store firm price, timing, access, condition, requested documents and who owes the next action with their source message. Answer the latest question first. Ask only for the missing fact that changes the decision. Never imply personal review or a completed action without evidence.

For example, after an agent says the price is firm and asks for an answer today, acknowledge the firm price and use the known decision. If the roof is the only obstacle, ask for the available bid. If the price is outside approved limits, record a reasoned pass and any agreed trigger for reopening.

## 3 · Diagnose pricing before expanding automatic sends

The manual quick buckets already contain Matt’s dollar ranges. The automatic engine uses an age floor that can dominate them. Its default minimum is $60,000 with $91/sq ft before 1950, $72 for 1950–1999 and $46 from 2000. Major damage, gut work and other evidence can raise the result.

| Living area | Light | Medium | Heavy |
|---|---:|---:|---:|
| Under 1,000 | $20–30k | $30–50k | $50–70k+ |
| 1,000 to under 1,500 | $40–50k | $50–70k | $70–90k+ |
| 1,500 to under 2,000 | $60–70k | $70–90k | $90–110k+ |
| 2,000 through 2,500 | $70–80k | $80–100k | $100–120k+ |
| Above 2,500 | $80–90k | $90–110k | $110–130k+ |

The offline comparison assigns exactly 1,000, 1,500 and 2,000 to the next band. The existing manual catalog includes those endpoints in the lower band. The embedded screen retains that behavior until the boundary policy is confirmed. Heavy has no hard maximum.

**Controlled example.** A 1,600 sq ft 1970 house with $800,000 after-repair value, $600,000 list price, five suitable comps and no condition evidence produced a $115,000 age floor. The medium range is $70,000–90,000 if the condition supports it. Holding repairs at $115,000 isolates the effect of pricing policy.

| Calculation | Opening price |
|---|---:|
| Manual at 75% less repairs and $30,000 | $455,000 |
| Engine at 70% less repairs and $30,000 | $415,000 |
| Grade B after a further 10% reduction | $373,500 |

That $81,500 difference is independent of comps and rehab. Separately, substituting the medium midpoint would move the undiscounted opening by $35,000. There is no evidence in this example that the property qualifies for medium. Keep the opening, negotiating ceiling and downstream buyer economics separate.

**Historical checks.** The saved offer snapshots contain 21 bucket selections, 19 with usable size. In 13 of those 19 the stored bucket amount differs from the final repair input. Revisions repeat houses. Do not train on a selected button as if it were the final estimate.

The 17-deal fixture yielded eight records with usable size and positive manual rehab after excluding known non-single-family assets. Only three explicitly confirmed single-family type. The basic age floor exceeded Matt's estimate in five. All five available buyer estimates exceeded the heavy reference by $5,000–220,000, with a median excess of $65,000. These are buyer estimates in a small selected sample, not invoices. Use the buckets for typical scopes. Escalate structural, gut, major systems, unusually large homes and conflicting evidence to deeper review. Reproduce with node scripts/replay-rehab-guide.mjs.

The 120-day pricing scorecard had 141 records, only 14 manual comparisons, a 12.2% median ARV discrepancy and zero matched resales. A and B were marked live while neither met the scorecard readiness checks. A separate 1,102-record merged replay yielded 17 usable current-engine house comparisons. In 13 the ARV was unchanged and in 11 rehab was unchanged. The largest discrepancy was policy in four, ARV in three and rehab in one. Nine had little overall gap. Accepting a prefilled value is weak validation.

**Lower-cost workflow.** Resolve the parcel first. Reuse recent evidence unless facts have changed. Select nearby renovated sold comps with comparable structure, size, condition and market. Record rejected comps, date, range and uncertainty. The engine still has a Bricked fallback for uncertain or missing values. When both sources agree within 10% the engine can use Bricked, otherwise it can take the lower value and flag uncertainty. A disagreement can still leave a Grade B. Use paid evidence only when it could change a decision. Compare incremental improvement per dollar against the existing approach.

Run both policies offline on identical evidence. Track signed and absolute errors for ARV, repair estimate, opening and ceiling separately. Validate against independent buyer bids, observed resales and realized costs where available. Require the current readiness checks, independent holdout evidence and no wrong-property, duplicate or over-ceiling sends in replay before expanding authority. Start with ordinary, well-supported single-family cases. A discount cannot resolve uncertain identity or value. Luxury requires parcel feasibility, teardown sales and builder demand on a separate path.

## 4 · Follow up on the right property

| Recorded jobs with four days of observation | Jobs | Nearby sent or delivered SMS | Subsequent inbound SMS |
|---|---:|---:|---:|
| Offer reminder | 154 | 107 | 66 |
| Hot opportunity | 81 | 62 | 50 |
| Passed listing check-in | 264 | 158 | 93 |
| Second look | 25 | 12 | 9 |

The contact-level window starts one minute before the job and ends 24 hours after it. Replies are within 72 hours of the first matching SMS and can include stops. The 47 unmatched offer reminders may include held drafts, skips, failures or other channels. Do not redeliver them blindly.

Of 227 offer records with a successful first send, a conversation match and adequate history through November 26, 195 had inbound contact within three days. Of the 32 quiet records, 23 had later outbound activity on days 2–14 and 17 of those saw subsequent inbound activity. The remaining nine had pass or unavailable statuses at snapshot time. **Handling replies deserves at least as much attention as increasing reminder volume.**

The existing funnel uses sent outbox rows. The sweep also writes offer follow-up history when a job starts and reads that history as consumed steps. Keep the claim for duplicate prevention. Reconcile each attempt to the outbox and provider by location, property, recipient, revision, step and message ID. Distinguish queued, held, sent, delivered, failed, unknown and answered. Resolve unknowns before retrying. Confirmed failures need bounded recovery. A new inbound pauses the ladder until answered. A promised date takes precedence over the default days 3, 7 and 14. Stop on opt-out, human takeover, acceptance, closure or superseded terms. Recheck at send time.

## 5 · Rollout inside GoHighLevel

1. Keep the Custom Menu Link iframe, location-scoped broker, existing address and agent fields, extension handoff and manual controls. Add a compact price breakdown on New Offer and delivery state, last response and next action on History. Keep automation server-side so it continues when the iframe closes.
2. Run the recovered conversation safeguards and pricing alternatives in replay. Check duplicate requests, wrong-house replies, promise fulfillment, ambiguous acceptances, contact preferences and missed agent asks. Link every proposed change to cases where it improves outcomes and cases where it could regress.
3. Compare the old and proposed decisions on fresh cases before changing outbound behavior. Sample both passes and sends. Track human minutes, paid calls, time to disposition, delivered offers, counters, contracts, fall-throughs and contribution by lane. Record manual edits with a reason and preserve the original prediction.
4. Use reviewed examples separated by agent, buyer, owner and builder. A weekly review should propose changes, replay them against held-out examples and support rollback. Of 22 deal outcomes, seven closed, two remained open and 13 fell through. Four losses cited buyer price, three rehab and one ARV. With this volume, avoid automatic repricing from a handful of replies.

**Local implementation status.** The integration branch preserves the prior Antigravity work separately. The embedded manual rehab pane now explains the baseline gap. The offline desk demonstrates routing, takeover, grouped decisions, receipt checks and the rehab comparison using samples. It has no live CRM connection. Production behavior, thresholds and schedules have not been changed. A live iframe and extension test plus provider receipt reconciliation remain before deployment.
