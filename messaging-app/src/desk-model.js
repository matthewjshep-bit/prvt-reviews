// A reversible inbox projection. No status edits, CRM moves or sends.
import { oldDuplicateDrafts } from "@shared/stale-unsent.js";
import { sameRaisedHouse } from "@shared/ghl-stages.js";
import { offerStage } from "@shared/offer-stage.js";
import { isHot } from "@shared/offer-status.js";

export function fileDrafts(rows, now = Date.now()) {
  const byId = new Map(rows.map(o => [o.id, o]));
  const filed = new Map();
  for (const {offerId, decidedId} of oldDuplicateDrafts(rows, {now, sameHouse:sameRaisedHouse})) {
    const d = byId.get(offerId), other = byId.get(decidedId);
    if (!d.address || !other.address || d.status !== "draft" || d.needsMatt || d.sends?.length ||
        d.floatSentAt || d.floatedAt || d.approved || isHot(d) || d.nextFollowUp?.stale || d.nextFollowUp?.at ||
        (d.nextFollowUp && d.nextFollowUp.kind !== "draft")) continue;
    if ([d.updatedAt, d.statusAt].some(t => t && !(Date.parse(t) < now - 14*86400000))) continue;
    filed.set(d.id, other.supersededBy?.id || decidedId);
  }
  return rows.map(o => {
    if (filed.has(o.id)) return {...o, filedWith:filed.get(o.id)};
    const next = o.nextFollowUp;
    const active = next && (next.stale || next.at || !["draft","stopped"].includes(next.kind));
    // lastActivity is shared by every house for this agent (offers-list.js).
    const recent = Date.parse(o.updatedAt) >= now-14*86400000;
    return active || recent || isHot(o) ? {...o,deskActive:true} : o;
  });
}

export function priority(o, late, fresh) {
  if (o.supersededBy || o.deal || o.filedWith) return null;
  if (o.needsMatt) return 0;
  if (o.nextFollowUp?.who === "machine" && !late) return null;
  const {stage,sub} = offerStage(o,{texted:false});
  if (sub === "hot" || sub === "countered") return 1;
  if (sub === "passed" || sub === "accepted") return null;
  if (late && o.nextFollowUp?.who !== "machine") return 2;
  if (stage === "draft" && fresh && !o.autoUnderwrite && (!o.nextFollowUp || o.nextFollowUp.kind === "draft" || o.nextFollowUp.kind === "stopped")) return 3;
  return null;
}
