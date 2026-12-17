// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// A claim is an idempotency lock. Only the matching outbox row can
// establish a send. Older claims without version information stay historical.
export function nudgeReceipt({ offerId, contactId, locationId, attempts = [], anchor, drafts = [], now = Date.now() }) {
  const last = attempts.filter(f => f?.kind === "offer_nudge" && f.tracking === 1 &&
    Date.parse(f.at) >= Date.parse(anchor)).sort((a,b) => Date.parse(b.at)-Date.parse(a.at))[0];
  if (!last) return null;
  const hold = (label, reason) => ({ blocked: true, label, reason });
  const matches = drafts.filter(d => last.jobId && d?.jobId === last.jobId &&
    d.contactId === contactId && (!locationId || locationId === d.locationId) &&
    d.outbound?.kind === last.kind && d.outbound.offerId === offerId &&
    Number(d.outbound.step) === Number(last.step));
  if (matches.length !== 1) return hold("Verify reminder", "Missing or ambiguous outbox record. Check the thread before retrying.");
  const [d] = matches;
  const status = String(d.delivery?.status || "").toLowerCase();
  if (["failed","undelivered","error","bounced","rejected"].includes(status) || d.status === "failed")
    return hold("Delivery failed", "Verify the recipient and channel before retrying.");
  if (["unknown","pending","queued","sending"].includes(status))
    return hold("Verify delivery", "Provider status is unresolved. Reconcile the existing message before another touch.");
  if (d.status === "scheduled" || d.status === "sending")
    return hold("Reminder pending", "An existing reminder is still in progress.");
  if (d.status !== "sent" || !d.sentAt || !(Date.parse(d.sentAt) >= Date.parse(last.at)-60000) || Date.parse(d.sentAt)>now)
    return hold("Verify reminder", "No confirmed send for this step. Check the outbox.");
  return { blocked: false, label: status === "delivered" ? "Delivered" : "Sent · delivery unconfirmed", at: d.sentAt };
}
