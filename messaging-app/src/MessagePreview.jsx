import React, {useEffect,useRef,useState} from "react";
import {Clock, FileText, RefreshCw, X} from "lucide-react";
import ContactLink from "./ContactLink.jsx";
import {getMessagePreview} from "./api.js";

const pacific = new Intl.DateTimeFormat("en-US",{month:"short",day:"numeric",hour:"numeric",minute:"2-digit",timeZone:"America/Los_Angeles"});
export function when(at,now,scheduled=true) {
  const t=Date.parse(at);
  if(!Number.isFinite(t))return "Time unavailable";
  return (scheduled && t<=Date.parse(now) ? "Due · " : "")+pacific.format(t)+" PT";
}
const names={agent_pulse:"Agent check-in",buyer_pulse:"Buyer check-in",lot_owner_open:"Owner introduction",lot_owner_follow:"Owner follow-up",float:"Price discussion",reply:"Reply",outreach_nudge:"Agent follow-up"};
const signalLabels={conditional:"Conditional interest",acceptance:"Possible acceptance",counter:"Possible counter",realm_yes:"Price may work",deal_available:"Possible deal",wants_call:"Call requested"};
export function Preview({data,show,change,refresh,error,busy,offset=0,go,lane="all"}) {
  const laneName=lane==="luxury"?"Luxury · Owners & builders":lane==="agents"?"Agent acquisitions":"All lanes";
  const wrapper=useRef(null);
  const [signalsOnly,setSignalsOnly]=useState(false);
  useEffect(()=>setSignalsOnly(false),[show]);
  useEffect(()=>{
    if(!show)return;
    const outside=e=>{if(!wrapper.current?.contains(e.target))change("")};
    const escape=e=>{if(e.key==="Escape"){change("");wrapper.current?.querySelector('[aria-expanded="true"]')?.focus()}};
    document.addEventListener("pointerdown",outside);
    document.addEventListener("keydown",escape);
    return ()=>{document.removeEventListener("pointerdown",outside);document.removeEventListener("keydown",escape)};
  },[show,change]);
  const paused=data && (!data.enabled || !data.sendsEnabled);
  const active=show==="scheduled";
  const ready=show && data?.show===show && (data.offset??0)===offset;
  useEffect(()=>{if(ready) wrapper.current?.querySelector(".sf-preview")?.scrollTo?.(0,0)},[ready,offset]);
  const replies=show==="replies";
  const signals=replies ? (data?.rows||[]).filter(row=>signalLabels[row.signal]) : [];
  const filtered=replies && signalsOnly && signals.length>0;
  const rows=filtered ? signals : data?.rows||[];
  const selected=replies?"draft":show;
  const count=replies?data?.held?.replies:data?.counts?.[show];
  return <div className="sf-messages" ref={wrapper}>
    <div className="sf-tabs" role="group" aria-label={"Message queue · "+laneName}>
      {["scheduled","draft"].map(key=><button type="button" key={key} aria-expanded={selected===key}
        onClick={()=>change(selected===key?"":key)}>
        {key==="scheduled"?<Clock size={15}/>:<FileText size={15}/>}
        {key==="scheduled"?"Scheduled":"Message drafts"} <b>{error?"—":data?.counts?.[key]?.toLocaleString("en-US")??"…"}</b>
        {key==="scheduled" && !error && (paused ? <span>Paused</span> : data?.next && <span>{when(data.next,data.now)}</span>)}
      </button>)}
    </div>
    {show && <section className="sf-preview" aria-label="Message preview">
      <div className="flex items-center gap-3">
        <strong className="mr-auto">{active?"Scheduled messages":"Unscheduled drafts"} · {laneName}</strong>
        <button type="button" disabled={busy} aria-label="Refresh messages" onClick={refresh}><RefreshCw size={16}/></button>
        <button type="button" aria-label="Close preview" onClick={()=>change("")}><X size={17}/></button>
      </div>
      {error ? <p role="alert">Queue unavailable. Refresh to try again.</p> : !ready ? <p role="status">Loading messages…</p> : <>
        <p>{active ? paused ? "Sending is paused. These times may change." : "Send times depend on final checks. See Offers → Automated follow-up for planned property touches." : "These messages have no send time. Offer drafts are separate."}</p>
        {!active && <div className="sf-tabs mt-2" role="group" aria-label="Filter message drafts">
          <button type="button" aria-pressed={!replies} onClick={()=>change("draft")}>All drafts {data.counts?.draft?.toLocaleString("en-US")}</button>
          <button type="button" aria-pressed={replies && !filtered} onClick={()=>{setSignalsOnly(false);change("replies")}}>Replies only {data.held?.replies}</button>
          {signals.length>0 && <button type="button" aria-pressed={!!filtered} onClick={()=>setSignalsOnly(!filtered)}>Deal signals {signals.length}</button>}
        </div>}
        {!active && !replies && !!data.held?.groups?.length && <details className="mt-2 text-sm">
          <summary className="cursor-pointer">Why {data.held.machine} automated drafts are held</summary>
          {data.held.groups.map((g,i)=><p key={i}><strong>{g.n} {g.label}</strong> · {g.reason}{g.stale>0 && ` · ${g.stale} over 4 days old`}</p>)}
        </details>}
        {!data.rows.length && <p>{count===0 ? active?"No messages scheduled.":replies?"No draft replies.":"No open message drafts." : "No preview available. Check the queue again."}</p>}
        {(offset>0||data.more) && <nav className="flex items-center justify-between" aria-label="Queue pages">
          <button type="button" disabled={!offset||busy} onClick={()=>go(Math.max(0,offset-data.size))}>Previous</button>
          <span>Page {1+Math.floor(offset/data.size)}{count!=null?" of "+Math.ceil(count/data.size):""}</span>
          <button type="button" disabled={!data.more||busy} onClick={()=>go(offset+data.size)}>Next</button>
        </nav>}
        {offset===0 && data.rows.length>0 && <p>{filtered?"Signals in latest":active?"Earliest":"Latest"} {data.rows.length} of {count??"unknown"} · Updated {when(data.now,data.now,false)}</p>}
        {signals.length>0 && <p>Signals come from the original message. Open the contact to check the latest conversation.</p>}
        <ul>{rows.map(row=><li key={row.id}>
          {signalLabels[row.signal] && <strong className="text-teal-800">{signalLabels[row.signal]}</strong>}
          <div className="flex flex-wrap items-center justify-between gap-1">
            <ContactLink contactId={row.contactId} name={row.contactName||"Open contact"} party={row.party} className="font-semibold text-teal-800"/>
            <time>{when(row.at,data.now,active)}</time>
          </div>
          <small>{row.channel==="email"?"Email":row.channel==="sms"?"SMS":"Message"} · {names[row.kind]||row.kind.replaceAll("_"," ")}{row.property?" · "+row.property:""}</small>
          <div>{row.signal==="conditional"?null:row.text||"No message text"}</div>
          {row.reason && <p className="text-amber-800">{row.reason}</p>}
        </li>)}</ul>
      </>}
    </section>}
  </div>
}

export default function MessagePreview({lane="all"}){
  const [offset,go]=useState(0),[show,setShow]=useState(""),[version,setVersion]=useState(0),[data,setData]=useState(null),[error,fail]=useState(false),[busy,setBusy]=useState(false);
  const change=React.useCallback(key=>{go(0);setShow(key)},[]);
  useEffect(()=>{
    let current;
    function load(){
      if(document.hidden)return;
      current?.abort();
      const controller=new AbortController();
      current=controller;
      setBusy(true);
      getMessagePreview(show,controller.signal,offset,lane).then(r=>{
        if(!Array.isArray(r.rows)||r.show!==show||r.lane!==lane)throw Error("Unavailable");
        if(!controller.signal.aborted){setData(r);fail(false)}
      }).catch(()=>{if(!controller.signal.aborted)fail(true)}).finally(()=>{if(!controller.signal.aborted)setBusy(false)});
    }
    load();
    const timer=setInterval(load,show?30000:60000);
    document.addEventListener("visibilitychange",load);
    return ()=>{current?.abort();clearInterval(timer);document.removeEventListener("visibilitychange",load)};
  },[show,version,offset,lane]);
  return <Preview {...{data,show,change,error,busy,offset,go,lane}} refresh={()=>setVersion(n=>n+1)}/>;
}
