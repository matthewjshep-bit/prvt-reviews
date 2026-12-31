// MessagePreview.jsx — one button on Automation → Scheduled & sent: what the
// app is about to send by itself. It opens a panel with the scheduled messages
// and, beside them, the drafts it is holding, each with why. It was beside the
// Offers and Luxury headings until 2026-12-31 (Matt: "idk what that is").
import React, {useEffect,useRef,useState} from "react";
import {Clock, RefreshCw, X} from "lucide-react";
import {plainHold} from "@shared/lane-breaker.js";
import ContactLink from "./ContactLink.jsx";
import {getMessagePreview} from "./api.js";

const pacific = new Intl.DateTimeFormat("en-US",{month:"short",day:"numeric",hour:"numeric",minute:"2-digit",timeZone:"America/Los_Angeles"});
export function when(at,now,scheduled=true) {
  const t=Date.parse(at);
  if(!Number.isFinite(t))return "Time unavailable";
  return (scheduled && t<=Date.parse(now) ? "Due · " : "")+pacific.format(t)+" PT";
}
const names={agent_pulse:"Agent check-in",buyer_pulse:"Buyer check-in",lot_owner_open:"Owner introduction",lot_owner_follow:"Owner follow-up",float:"Price discussion",reply:"Reply",outreach_open:"Agent first text",outreach_nudge:"Agent follow-up",blast_open:"Deal text",blast_nudge:"Deal follow-up",gatekeeper_text:"Attorney or title text"};
const signalLabels={conditional:"Conditional interest",acceptance:"Possible acceptance",counter:"Possible counter",realm_yes:"Price may work",deal_available:"Possible deal",wants_call:"Call requested"};
export function Preview({data,show,change,refresh,error,busy,offset=0,go,lane="all"}) {
  const laneName=lane==="luxury"?"Luxury messages":lane==="agents"?"Agent messages":"All messages";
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
  // In Automation's words (AutopilotCard): "Paused" is the person's own switch;
  // the server's send switch is "Sending off". Automation counts every lane together.
  const stopped=!data ? "" : !data.enabled ? "Paused" : !data.sendsEnabled ? "Sending off" : "";
  const stoppedLine=!data ? "" : !data.enabled ? "Automatic texts are paused, so none of these go out." : "Sending is switched off on the server, so none of these go out.";
  const noun=lane==="luxury"?"luxury texts":lane==="agents"?"agent texts":"texts";
  const scheduledCount=data?.counts?.scheduled;
  const chipTitle=scheduledCount==null ? undefined : `${scheduledCount.toLocaleString("en-US")} ${noun} scheduled to send by themselves.${lane==="all"?"":" Automation counts every lane together."}${stopped?` ${stoppedLine}`:""}`;
  // Homeowners' texts are paused by hand (lotFinder.focus), whatever else is on.
  const ownersPaused=lane==="luxury" && Boolean(data?.ownersPaused);
  const active=show==="scheduled";
  const ready=show && data?.show===show && (data.offset??0)===offset;
  useEffect(()=>{if(ready) wrapper.current?.querySelector(".sf-preview")?.scrollTo?.(0,0)},[ready,offset]);
  const replies=show==="replies";
  const signals=replies ? (data?.rows||[]).filter(row=>signalLabels[row.signal]) : [];
  const filtered=replies && signalsOnly && signals.length>0;
  const rows=filtered ? signals : data?.rows||[];
  const count=replies?data?.held?.replies:data?.counts?.[show];
  return <div className="sf-messages" ref={wrapper}>
    <div className="sf-tabs">
      <button type="button" aria-expanded={!!show} onClick={()=>change(show?"":"scheduled")} title={error||ownersPaused?undefined:chipTitle}>
        <Clock size={15} aria-hidden="true"/>
        {ownersPaused?"Owner texts paused":<>Scheduled {noun} <b>{error?"—":scheduledCount?.toLocaleString("en-US")??"…"}</b></>}
        {!error && !ownersPaused && (paused ? <span>{stopped}</span> : data?.next && <span>Next {when(data.next,data.now)}</span>)}
      </button>
    </div>
    {show && <section className="sf-preview" aria-label={laneName}>
      <div className="flex items-center gap-3">
        <strong className="mr-auto">{laneName}</strong>
        <button type="button" disabled={busy} aria-label="Refresh messages" onClick={refresh}><RefreshCw size={16}/></button>
        <button type="button" aria-label="Close messages" onClick={()=>change("")}><X size={17}/></button>
      </div>
      <div className="sf-tabs mt-2" role="group" aria-label="Which messages">
        <button type="button" aria-pressed={active} onClick={()=>change("scheduled")}>Scheduled <b>{data?.counts?.scheduled?.toLocaleString("en-US")??"—"}</b></button>
        <button type="button" aria-pressed={!active} onClick={()=>change("draft")}>Held drafts <b>{data?.counts?.draft?.toLocaleString("en-US")??"—"}</b></button>
      </div>
      {error ? <p role="alert">Couldn't read the messages. Press refresh to try again.</p> : !ready ? <p role="status">Loading messages…</p> : <>
        <p>{active ? ownersPaused ? "Texts to homeowners are paused. None go out until Matt turns them back on." : paused ? stoppedLine : "These send by themselves after a last check. Open a person to stop or change theirs." : "The app wrote these and is holding them. Open a person to edit, send or dismiss theirs."}</p>
        {!active && <div className="sf-tabs mt-2" role="group" aria-label="Filter held drafts">
          <button type="button" aria-pressed={!replies} onClick={()=>change("draft")}>All held</button>
          <button type="button" aria-pressed={replies && !filtered} onClick={()=>{setSignalsOnly(false);change("replies")}}>Replies to people {data.held?.replies??data.replies}</button>
          {signals.length>0 && <button type="button" aria-pressed={!!filtered} onClick={()=>setSignalsOnly(!filtered)}>Deal signals {signals.length}</button>}
        </div>}
        {!active && !replies && !!data.held?.groups?.length && <details className="mt-2 text-sm">
          <summary className="cursor-pointer">Why {data.held.machine} automatic texts are held</summary>
          {data.held.groups.map((g,i)=><p key={i}><strong>{g.n} {g.label}</strong> · {plainHold(g.reason)}{g.stale>0 && ` · ${g.stale} over 4 days old`}</p>)}
        </details>}
        {!data.rows.length && <p>{count===0 ? active?"Nothing is scheduled.":replies?"No replies are held.":"Nothing is held." : "Couldn't show these. Press refresh to try again."}</p>}
        {(offset>0||data.more) && <nav className="flex items-center justify-between" aria-label="Message pages">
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
          {row.reason && <p className="text-amber-800">{plainHold(row.reason)}</p>}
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
