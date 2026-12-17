// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

const norm=s=>String(s||"").trim().toLowerCase().replace(/[.,]/g,"").replace(/\s+/g," ");

export function answeredByLetter(d,o) {
  if (!o?.id || !o.contactId || !o.locationId || d?.locationId!==o.locationId ||
      d.contactId!==o.contactId || d.status!=="draft" || d.outbound || d.heldAt ||
      !/^\d+\s/.test(norm(o.address)) || norm(d.propertyAddress)!==norm(o.address) ||
      d.party!=="agent" || d.channel!=="sms" || d.humanActive || d.humanReason) return false;
  // Only a standalone request for the nonbinding letter. Never infer an
  // answer to a price, an additional question or a request for a contract.
  if(!/^(?:please |can you |could you )?(?:text|send)(?: me| us)? (?:a |the |your )?(?:loi|letter of intent|written offer)(?: please)?[.!?]*$/i.test(String(d.inbound||"").trim()))return false;
  return (o.sends||[]).some(s=>Date.parse(s.ts)>Date.parse(d.createdAt) &&
    s.results?.sms?.ok===true && s.docs?.includes("image") && s.letter?.image===true);
}

export function letterStatus(o) {
  const last=o.sends?.at(-1);
  const pending=o.autoSendPending;
  const ts=Date.parse(last?.ts)||0;
  for (const [row,label] of [[pending,"Letter pending"],[o.autoSendGaveUp,"Letter held"],[o.paperHeld,"Letter held"]].sort((a,b)=>(Date.parse(b[0]?.at)||0)-(Date.parse(a[0]?.at)||0))) {
    if(row && (!last || Date.parse(row.at)>ts))return {label,why:row.reason,attention:true};
  }
  if(!last) return null;
  const attempts=["sms","email"].filter(k=>typeof last.results?.[k]?.ok==="boolean");
  if(!attempts.length)return null;
  const failed=attempts.filter(k=>!last.results[k].ok);
  const names={both:"MMS and email",sms:last.letter?.image?"MMS":"Text",email:"Email"};
  const parts=attempts.map(k=>names[k]+(failed.includes(k)?" failed":" sent"));
  if(last.letter?.link)parts.push("Page via "+names[last.letter.link]);
  return {label:(last.letter?.direct?"Auto · ":"")+parts.join(" · "),attention:!!failed.length,
    why:failed.map(k=>last.results[k].error).filter(Boolean).join(" · ")};
}
