// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// draft-lane.js — whose conversation a reply draft belongs to.
//
// A homeowner on a luxury lot is answered by the agent-side bot wearing the
// owner script, and a builder by the investor-side bot, so `party` alone puts
// what was learned from one in front of the other (2026-12-12). Pure.

export const LANES = ["agent", "investor", "owner", "builder"];
export const LANE_PARTY = Object.freeze({ agent: "agent", investor: "investor", owner: "agent", builder: "investor" });

/** laneFor({ party, lane }) → the lane a conversation is in now; "" when it's nobody we place. */
export const laneFor = ({ party = "", lane = "" } = {}) => (lane === "owner" && party !== "investor" ? "owner" : lane === "builder" && party === "investor" ? "builder" : party === "agent" || party === "investor" ? party : "");

/**
 * laneOfDraft(draft) → "agent" | "investor" | "owner" | "builder" | ""
 *
 * A buyer's draft from before the lane was kept on it could be a builder's,
 * so it says "" rather than guess.
 */
export function laneOfDraft(d = null) {
  if (!d) return "";
  if (d.party === "owner" || ["lot_owner", "lot-finder"].includes(d.partySource) || d.lane === "owner" || d.autoSend?.code === "owner_lane") return "owner";
  if (d.party === "investor") return d.lane === undefined ? "" : laneFor({ party: "investor", lane: d.lane });
  return d.party === "agent" ? "agent" : "";
}
