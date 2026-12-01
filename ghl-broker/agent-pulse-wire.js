// agent-pulse-wire.mjs — the check-in plan over a pipe, both ways
// (agent-pulse.js planAgentPulseIsolated, agent-pulse-worker.mjs). JSON has
// no Infinity: with no daily cap the plan's `seats` is Infinity, and
// JSON.stringify would make it null (and the run would then seat nobody).

/** encodePlan(plan) → the plan with `seats: "all"` for an uncapped day. */
export function encodePlan(plan) {
  if (!plan || typeof plan !== "object") return plan;
  return { ...plan, seats: Number.isFinite(plan.seats) ? plan.seats : "all" };
}

/** decodePlan(wire) → the plan with `seats` a number or Infinity. */
export function decodePlan(wire) {
  if (!wire || typeof wire !== "object") throw new Error("the check-in plan came back empty");
  if (!Array.isArray(wire.picks)) throw new Error("the check-in plan came back without its picks");
  const seats = wire.seats === "all" ? Infinity : Number(wire.seats);
  return { ...wire, seats: Number.isFinite(seats) ? seats : Infinity };
}
