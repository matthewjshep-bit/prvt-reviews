// flow-words.js — what Reports → Activity calls each step of a deal. The
// steps themselves are shared/flow.js FLOW_STAGES; those names also go to
// Slack and the nightly digest, so the plain ones are kept here.

const WORDS = {
  found: ["Agents found", "listing agents added from a search"],
  first_text: ["First texts", "the first text to a new agent went out"],
  replied: ["Agents replied", "an agent answered, by text or call"],
  talked: ["Phone calls", "a call with an agent of 45 seconds or more, or one you logged"],
  underwritten: ["Priced automatically", "a house the app priced by itself"],
  floated: ["Our number texted", "our number went out by text, before any paper"],
  offered: ["Written offers", "the written offer went to the agent"],
  countered: ["Countered", "they came back with a number"],
  contract: ["Under contract", "an offer became a deal"],
  blasted: ["Sent to buyers", "a deal went out to buyers"],
  opened: ["Package opened", "a buyer opened the deal package"],
  buyer: ["Buyer committed", "a buyer said yes"],
  closed: ["Assigned or closed", "counted once a deal"],
};

export const stageLabel = (s) => WORDS[s?.key]?.[0] || s?.label || "";
export const stageHint = (s) => WORDS[s?.key]?.[1] || s?.hint || "";
