// Per-location, aggregate-only history. A queue read is evidence of a poll,
// never proof of delivery. No messaging or provider calls from this monitor.
import { pacificParts } from "./shared/follow-up-engine.js";
import { STALE_RUN_MS } from "./daily-gate.js";

const key = "operationsWeek";
const minute = 60000;
const polls = new Map();
export function queueRead(locationId, now = Date.now()) {
  polls.set(locationId, now);
}
function day(t) {
  const {y,m,d} = pacificParts(t);
  return Date.UTC(y,m-1,d) / 86400000;
}

export function sweepState(doc, now, expected, hour) {
  if (!expected) return "off";
  const ran = Date.parse(doc?.lastDaily);
  if (!Number.isFinite(ran) || day(ran) !== day(now)) {
    const h = new Date(now).getUTCHours();
    return pacificParts(now).h >= 16 || (h >= hour+1 && h >= 12) ? "missing" : "waiting";
  }
  if (doc.run) return now - ran > STALE_RUN_MS ? "delayed" : "running";
  if (doc.failed) return "failed";
  if (doc.last?.status !== "done") return "incomplete";
  return doc.last.errors || doc.last.readTruncated ? "partial" : "done";
}

export async function recordOperations({store, locationId, failed, expected, hour, live, now = Date.now()}) {
  const [previous, sweep, scheduled, drafts, overdue, pending, groups, tier] = await Promise.all([
    store.getJobCursor(locationId,key),
    store.getJobCursor(locationId,"followUp"),
    store.countReplyDrafts(locationId,{status:"scheduled"}),
    store.countReplyDrafts(locationId,{status:"draft"}),
    store.listReplyDrafts(locationId,{status:"scheduled",dueBy:new Date(now-30*minute).toISOString(),limit:101}),
    store.countPendingLetters(locationId),
    store.heldDraftGroups(locationId),
    store.getJobCursor(locationId,"tierOneUnderwrite"),
  ]);
  const date = day(now);
  const history = (previous?.doc?.history || []).filter(r=>r.date > date-7 && r.date <= date);
  const today = history.at(-1)?.date === date ? history.pop() : {};
  const state = sweepState(sweep?.doc,now,expected,hour);
  const poll = polls.get(locationId);
  const late = overdue.length;
  const stalled = !poll || now-poll > 5*minute;
  const gap = previous?.at && now-Date.parse(previous.at) > 45*minute;
  const issue = failed.length || stalled || gap || late || !live ||
    !["done","waiting","running"].includes(state);
  history.push({ date, checks:(today.checks||0)+1, flagged:(today.flagged||0)+(issue?1:0),
    peakLate:Math.max(today.peakLate||0,late), state,
    started:["done","partial"].includes(state) ? sweep.doc.last.started : null });
  const at = new Date(now).toISOString();
  await store.setJobCursor(locationId,key,{at,doc:{
    history, failed, scheduled, drafts, late, live, pending,
    replies: groups.filter(g=>!g.machine).reduce((n,g)=>n+g.n,0),
    reviews: tier?.at && day(Date.parse(tier.at))===date ? tier.doc.started : 0,
    queueAt:poll ? new Date(poll).toISOString() : null,
  }});
}

export async function readOperations(store, locationId, now = Date.now()) {
  const cursor = await store.getJobCursor(locationId,key);
  if (!cursor?.doc?.history?.length) return null;
  const doc = cursor.doc;
  const poll = Math.max(polls.get(locationId)||0,Date.parse(doc.queueAt)||0);
  return {...doc,at:cursor.at,stale:now-Date.parse(cursor.at)>45*minute,
    queueStale:!poll || now-poll>5*minute,
    history:doc.history.filter(r=>r.date>day(now)-7)};
}
