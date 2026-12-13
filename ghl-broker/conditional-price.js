// A willingness to review an offer is not assent, even at our exact number.
export const conditionalReason = "The seller may consider a price. No agreement confirmed. Check the latest conversation.";
export function conditionalPrice(intent, text) {
  return ["acceptance","realm_yes"].includes(intent) &&
    /\b(?:(?:would|will|might|could|may|would probably|might be willing to)\s+(?:also\s+)?(?:consider|entertain|look at|review)|open to (?:considering|reviewing)|(?:might|may|could) (?:accept|take)|willing to (?:consider|review))\b/i.test(String(text||""));
}
export function previewSignal(d, includeSignals=true) {
  if (d.party!=="agent" || d.outbound || d.lane==="owner" || d.optOutMaybe) return {};
  if (d.conditionalPrice || conditionalPrice(d.intent,d.inbound))
    return {signal:"conditional",text:"",reason:conditionalReason};
  return includeSignals && ["acceptance","counter","realm_yes","deal_available","wants_call"].includes(d.intent) ? {signal:d.intent} : {};
}
