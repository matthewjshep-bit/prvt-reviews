# ShepFlips review branch

Open the Codex checkout in Antigravity as an existing folder. Its branch is codex/shepflips-v2. The original ShepFlips checkout and the earlier Claude worktree can stay open. Avoid editing both copies of a feature in parallel.

## Hand off to the original repository

From the Codex checkout, run the following to import the branch locally. It leaves the original checkout, index and working files alone. The script refuses to replace a divergent branch or a branch that is already checked out elsewhere.

```sh
bash scripts/review-branch.sh
```

For publication, this single command also imports the branch and then pushes only the review branch to the original repository's existing GitHub origin. It does not merge or deploy.

```sh
bash scripts/review-branch.sh --push
```

[Compare against main](https://github.com/matthewjshep-bit/prvt-reviews/compare/main...codex/shepflips-v2?expand=1) and create a draft pull request. Compare the base to current GitHub main. This checkout started at a2b33d47 and the local main was older. If the base moved, reconcile any overlapping work on the feature branch. The runbook lists automatic Render and Netlify deployment on main. Keep the development preview separate from the deployed app.

## What changed

* The broker and embedded Offers history now check new tracked reminder jobs by location, contact, offer, job and step. The latest offer send or handled conversation anchors the series. Unresolved jobs block further reminders until reconciled. Existing unversioned jobs retain legacy treatment. A successful outbox send without a carrier receipt is labeled unconfirmed. Explicit provider failures or unresolved statuses pause advancement. Missing history can require a manual check. The scheduler and list have bounded read windows.
* The embedded New Offer page keeps the address, agent, manual amount and companion workflow. It shows the age floor against the selected estimate and compares eligible photo scopes with Matt’s size ranges. Buckets are diagnostic, never authority to reduce the repair reserve. The engine reads a county condition code only when supplied. This branch adds no new county feed.
* An ARV over 10% above an identified agent estimate causes a hold on the engine quote and suppresses that number in a pass. The optional stricter Grade B setting admits only a repair-only miss through this check. Existing send limits and additional checks still apply. This new setting defaults off. The branch leaves margin and discount settings unchanged.
* The engine-mode paid fallback reserves its daily budget atomically per location on Postgres and skips excluded assets. Other underwriting modes have separate spending paths. The file fallback coordinates workers in one process only.
* Conversation replies receive cues about already answered questions and firm pricing. Reviewed examples remain controlled by the playbook setting and separated by lane. The scheduler gives up to two days of priority within the same eligible rank for distinct agent introductions. Existing outreach volume, suppression and daily limits stay in place.
* The standalone deal desk remains an offline sample. Its routing and takeover buttons do not operate the live queue. No migration of the current GHL custom menu link is required.

## Release checks

1. Run the GitHub workflow including the HTTP route tests and Postgres 16 storage tests. Local builds and pure logic checks alone cannot validate provider integration.
2. In an isolated staging location with outbound sends disabled, open the custom menu iframe with its location ID. Confirm the companion extension restores the selected contact. Create two properties for one agent. Check that the value, counter and follow-up stay attached to the correct property.
3. Exercise a failed delivery, scheduled text, manual takeover, opt-out, changed terms, affirmative response and a held reply. Confirm that no duplicate text or stale offer is released. Reconcile provider data before clearing a delivery hold.
4. Compare the current engine and proposed holds on new cases using the same evidence. Verify real buyer estimates, purchase prices and rehab costs independently. Track property-level introductions, valid offers, accepted offers, actual closes, paid lookups and interventions. Resolve the outstanding historical pricing tests before granting broader send authority.
5. Review the current production switches before merging. Some safeguards and ranking changes take effect when deployed under existing settings. No production setting was written from this checkout. If regressions appear, pause automation through existing controls and roll back the release through the deployment providers.
