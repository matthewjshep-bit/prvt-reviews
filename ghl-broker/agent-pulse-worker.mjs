// agent-pulse-worker.mjs — the check-in plan in its own process
// (agent-pulse.js planAgentPulseIsolated). Reads { locationId, saved, now,
// workflows, tierCards } as JSON on stdin (tierCards as [contactId, card]
// pairs), plans against the same store the broker uses (DATABASE_URL, or the
// JSON file at DATA_DIR), and writes the plan as JSON on stdout. Exits
// non-zero on any failure, with the message (never a name or a number) on
// stderr. Nothing here writes to the store.

import { planAgentPulse } from "./agent-pulse.js";
import { encodePlan } from "./agent-pulse-wire.js";

let input = "";
for await (const chunk of process.stdin) input += chunk;
try {
  const { locationId, saved = {}, now = Date.now(), workflows = null, tierCards = null } = JSON.parse(input || "{}");
  if (!locationId) throw new Error("no location");
  const plan = await planAgentPulse({ locationId, saved, now, workflows, tierCards: Array.isArray(tierCards) ? new Map(tierCards) : null });
  // The pool would keep the process up: write, then leave.
  process.stdout.write(JSON.stringify(encodePlan(plan)), () => process.exit(0));
} catch (e) {
  process.stderr.write(`${String(e?.message || e).slice(0, 200)}\n`);
  process.exit(1);
}
