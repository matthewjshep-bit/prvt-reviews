// Read-only desk projection. A task assignment never authorizes a send or a pass.
export function deskRoute(task) {
  if (task.decision || task.deadlineRisk || task.identityConflict)
    return {owner:'Matt', next:task.decision || 'Resolve the conflict before a commitment.'}
  if (task.retriesExhausted || task.providerBlocked)
    return {owner:'Operations', next:'Group by provider and restore access. Keep the property open.'}
  if (task.optOut) return {owner:'System', next:'Suppress all outreach. Preserve the contact preference.'}
  const next = {
    evidence:'Check the thread and documents for the roof report, then prepare one request for missing evidence.',
    address:'Check previous messages and listing links. If unresolved, prepare one address request. Hold paid lookups.',
    builder:'Match builder criteria and recent bids. Keep owner pricing on hold until demand is verified.',
    survey:'Check parcel data and documents for setbacks. Keep owner outreach in draft mode.',
    comps:'Reuse current evidence for this parcel. Retry only a transient failure within the existing budget.',
    delivery:'Check delivery receipts and alternate channels. Suppress duplicate sends and keep the task open.'
  }[task.job]
  return next ? {owner:'System',next} : {owner:'Matt',next:'Review an unclassified exception.'}
}

// Collapse repeated observations of the same decision, never two houses or
// two revisions. Incomplete keys remain independent. Latest state wins.
export function decisionQueue(observations) {
  const byDecision = new Map()
  for (const row of observations) {
    const parts=[row.location,row.lane,row.opportunity,row.reason,row.evidenceRevision]
    const key=parts.every(x=>x!=null && String(x).trim()) ? JSON.stringify(parts) : Symbol()
    const prev=byDecision.get(key)
    const latest=prev && prev.observedAt>row.observedAt ? prev : row
    byDecision.set(key,{...latest,firstSeen:Math.min(prev?.firstSeen??row.observedAt,row.observedAt),
      observations:(prev?.observations||0)+1})
  }
  return [...byDecision.values()].filter(x=>!x.resolved).map(x=>({...x,...deskRoute(x)}))
}

// Read-only projection of one offer revision. Never infer a receipt from
// a nearby text to the same agent or from a follow-up job starting.
export function followUpState(row) {
  if (row.optOut || row.closed) return 'Stopped'
  if (row.manualLock) return 'Manual review'
  if (row.inboundPending) return 'Answer first'
  if (!row.offerId || !row.revision || !row.contactId || !row.location || !row.messageId)
    return 'Verify send'
  const receipts = (row.receipts || []).filter(r =>
    ['location','offerId','revision','contactId','messageId'].every(k=>r[k]===row[k]))
  const has = status => receipts.some(r=>r.status===status)
  if (has('failed') || has('undelivered')) return 'Check delivery'
  if (!has('delivered')) return has('sent') ? 'Sent · unconfirmed' : 'Verify send'
  return 'Delivered'
}
