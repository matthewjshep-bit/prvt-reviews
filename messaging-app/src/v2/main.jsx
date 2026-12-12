import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Home, RotateCcw, ArrowRight, CircleCheck, FileText, TriangleAlert, ChevronRight, Clock3 } from 'lucide-react'
import './desk.css'
import { rehabGuide } from '../../../shared/rehab-guide.mjs'
import { rehabFloor } from '../../../shared/rehab-floor.js'
import { decisionQueue, followUpState } from './routing.js'

const agent = 'Agent wholesale', luxury = 'Luxury'
const lanes = ['All', agent, luxury]
const cases = [
  { job:'evidence', name:'Kirkland · Rose Hill', lane:agent, type:'Off market · Estate', issue:'Reconcile repair estimates', age:'Due today',
    evidence:'The listing agent described cosmetic work. The inspection notes also flag a roof replacement. The draft includes a $25,000 reserve for the roof.',
    question:'Can you send the roof report and any recent bids before we settle on a number?',
    facts:[['After-repair value','$850,000'],['Repairs incl. roof','$110,000'],['Draft purchase price','$455,000']],
    events:['Agent shared an off-market property','Three nearby closed sales matched','Roof scope flagged during underwriting'], price:455000, action:'Request roof report' },
  { job:'builder', name:'Bellevue · West Lake', lane:luxury, type:'Owner direct · Teardown', issue:'Confirm builder demand', age:'Due today',
    evidence:'Three nearby teardown sales support the lot estimate. No builder has confirmed a price for this parcel. Verify frontage and buildable area first.',
    question:'Would a 9,800 sq ft interior lot with 72 ft of frontage fit your current Bellevue criteria?',
    facts:[['Median lot sale','$1,300,000'],['Verified builder bids','None'],['Builder matches','2 potential']],
    events:['Owner indicated interest','Three lot sales matched','Two builder profiles matched the pocket'], action:'Check builder fit' },
  { decision:'Decide whether to reopen the price ceiling. No revised offer can leave the desk.', name:'Tacoma · North End', lane:agent, type:'On market · Fixer', issue:'Review a seller counter', age:'3h ago',
    evidence:'The counter exceeds the current ceiling by $10,000. Verify the electrical scope before reconsidering the price.',
    question:'Is there a recent electrical bid you can share? That would help us evaluate the counter.',
    facts:[['Counter','$370,000'],['Current ceiling','$360,000'],['Last offer','$345,000']], price:345000,
    events:['Listing matched agent criteria','Cash offer presented','Agent shared a counter'], action:'Request electrical bid' },
  { job:'address', name:'Renton · Highlands', lane:agent, type:'Off market · Single family', issue:'Resolve missing address', age:'5h ago',
    evidence:'The agent provided a street without a house number. Pricing is paused to prevent a lookup on the wrong property.',
    question:'What’s the full address in the Highlands so I can pull the right comps?',
    facts:[['Address','Incomplete'],['Comp lookup','Paused'],['Provider cost','$0']], events:['Agent introduced a property','Address check paused pricing'],action:'Confirm address' },
  { job:'survey', name:'Seattle · Magnolia', lane:luxury, type:'Owner direct · Corner lot', issue:'Verify site constraints', age:'Yesterday',
    evidence:'The parcel is on a corner. The available lot sales are interior lots. Verify setbacks before relying on those sales.',
    question:'Do you have a recent survey or site plan showing the setbacks?',
    facts:[['Lot area','8,650 sq ft'],['Comparable lots','2 interior'],['Site review','Pending']], events:['Owner responded','Corner lot flagged by site review'], action:'Request survey' }
]
const usd = n => n.toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:0})
function RehabComparison() {
  const [size,setSize]=useState('1600')
  const [year,setYear]=useState('1970')
  const [scope,setScope]=useState('Medium')
  const range=rehabGuide(Number(size),scope)
  const valid=range && Number.isInteger(+year) && +year>=1800 && +year<=2026
  const floor=valid && rehabFloor({sqft:+size,yearBuilt:+year}).floor
  return <details className="tracking"><summary>Compare rehab estimates · Typical houses</summary>
    <div><label>Living area (sq ft)<input type="number" min="1" value={size} onChange={e=>setSize(e.target.value)}/></label>
    <label>Year built<input type="number" min="1800" max="2026" value={year} onChange={e=>setYear(e.target.value)}/></label>
    <label>Condition<select value={scope} onChange={e=>setScope(e.target.value)}>{['Light','Medium','Heavy','Unknown','Gut or structural'].map(v=><option key={v}>{v}</option>)}</select></label></div>
    {valid?<div aria-live="polite"><b>Matt’s guide<br/>{usd(range.low)}–{usd(range.reference)}{range.openEnded?'+':''}</b>
    <strong>Age floor<br/>{usd(floor)}</strong>
    <span>{range.openEnded?'No upper limit. Verify major work before pricing.':'Guide only. Verify the scope before changing a price.'} The age floor excludes other adjustments.</span></div>:<p>Check size, year and scope. Unknown or major work needs more evidence.</p>}
  </details>
}
function OfferTracking() {
  const samples=[
    ['Tacoma · North End','delivered',true,'Counter received. Pause reminders.'],
    ['Everett · Riverside','started',false,'Job started. Check the provider before retrying.'],
    ['Kent · East Hill','undelivered',false,'Verify the contact and channel. Hold reminders.'],
    ['Burien · Lakeview','delivered',false,'Day 3 review due tomorrow if still quiet.']
  ]
  return <details className="tracking"><summary>Offer follow-up · 4 sample offers</summary>
    {samples.map(([name,status,inboundPending,note],i)=>{
      const ids={location:'demo',offerId:'offer-'+i,revision:1,contactId:'agent-'+i,messageId:'sms-'+i}
      return <div key={name}><b>{name}</b><strong>{followUpState({...ids,inboundPending,receipts:[{...ids,status}]})}</strong><span>{note}</span></div>
    })}
  </details>
}
function readLane(){
  try { const value = localStorage.getItem('sf-preview-lane'); if(lanes.includes(value)) return value } catch {}
  return lanes[0]
}
function Detail({item, decision, save, takeOver, auto}) {
  const [editing,setEditing] = useState(false)
  const [amount,setAmount] = useState(item.price || '')
  const [reason,setReason] = useState('')
  return <article>
    <div className="line"><small>{item.lane} / {item.type}</small><span className="tag">{decision?'Reviewed':auto?'System queue':'Needs Matt'}</span></div>
    <h2>{item.name}</h2>
    <div className="figures">{item.facts.map(([label,value])=><div key={label}><small>{label}</small><strong>{value}</strong></div>)}</div>
    <section><h3><TriangleAlert size={16} color="#92400e"/>{item.issue}</h3><p>{item.evidence}</p></section>
    <section className="next"><h3>{auto?'Automatic next step':'Next decision'}</h3><p>{!auto && item.job?'You took over this task. Review the evidence and choose how to proceed.':item.next}</p></section>
    <section><h3><FileText size={16}/>Suggested draft{item.action==='Check builder fit'?' to builder':''}</h3>
      <blockquote>{item.question}</blockquote></section>
    {decision ? <div className="line receipt"><div><b>{decision.label}</b><p>{decision.note}</p></div><button onClick={()=>save(null)}>Undo</button></div> :
      auto ? <button onClick={takeOver}>Take over review</button> : editing ? <form onSubmit={e=>{e.preventDefault();if(reason.trim())save({label:item.price?'Proposed '+usd(Number(amount)):'Review note saved',note:reason.trim()})}}>
        {item.price && <label>Proposed purchase price ($)<input type="number" required min="1" max="99999999" value={amount} onChange={e=>setAmount(e.target.value)}/></label>}
        <label>Reason for review<input autoFocus required maxLength={180} value={reason} onChange={e=>setReason(e.target.value)} placeholder="What needs to change?"/></label>
        <div className="actions"><button className="primary" disabled={!reason.trim()}>Save for review</button><button type="button" onClick={()=>setEditing(false)}>Cancel</button></div>
      </form> : <div className="actions">
        <button className="primary" onClick={()=>save({label:'Draft saved',note:item.action+' · No message sent'})}>Save draft <ArrowRight size={15}/></button>
        <button onClick={()=>setEditing(true)}>{item.price?'Suggest price':'Add review note'}</button>
        <button onClick={()=>save({label:'Passed',note:'Removed from this sample queue'})}>Pass</button>
      </div>}
    <section className="history"><h3><Clock3 size={16}/>Activity</h3>
      <ol>{item.events.map(event=><li key={event}>{event}</li>)}{item.observations>1&&<li>{item.observations} checks grouped into one decision</li>}{decision&&<li>{decision.label}</li>}</ol>
    </section>
  </article>
}
export function Desk(){
  const [lane,setLane]=useState(readLane)
  const [reviewed,setReviewed]=useState({})
  const [selected,select]=useState(null)
  const [tab,setTab]=useState(0)
  const [manual,setManual]=useState({})
  const done=tab===2
  const [status,notify]=useState('')
  const observations=cases.map((item,index)=>({...item,location:'demo',opportunity:index,
    evidenceRevision:1,reason:item.job||'counter',observedAt:1}))
  const rows=decisionQueue([...observations,{...observations[2],observedAt:2}]).filter(i=>lane==='All'||lane===i.lane)
  const pending=rows.filter(i=>!reviewed[i.name])
  const needs=i=>manual[i.name]||i.owner==='Matt'
  const lists=[pending.filter(needs),pending.filter(i=>!needs(i)),rows.filter(i=>reviewed[i.name])]
  const visible=lists[tab]
  const active=visible.find(i=>i.name===selected)||visible[0]
  function chooseLane(next){
    setLane(next);select(null);setTab(0);notify('')
    try{localStorage.setItem('sf-preview-lane',next)}catch{}
  }
  function save(value){
    setReviewed({...reviewed,[active.name]:value})
    notify(active.name+' · '+(value?.label||'Reopened'))
    select(null)
  }
  return <>
    <header><div className="wrap line"><div className="brand"><Home size={19}/>ShepFlips</div>
      <div className="switch" aria-label="Business lane" role="group">{lanes.map(l=><button key={l} aria-pressed={lane===l} onClick={()=>chooseLane(l)}>{l}</button>)}</div>
      <button className="reset" title="Reset sample decisions" onClick={()=>{setReviewed({});setManual({});chooseLane('All')}}><RotateCcw size={14}/>Reset demo</button>
    </div></header>
    <main className="wrap">
      <div className="line heading"><h1>Deal desk</h1><small>Sample data · No live sends · Decisions reset on refresh</small></div>
      <div className="overview">{[['Needs Matt',lists[0].length],['System queue',lists[1].length],['Reviewed',rows.length-pending.length],['In this view',rows.length]].map(([label,value])=><div key={label}><small>{label}</small><strong>{value}</strong></div>)}</div>
      {lane!==luxury && <><OfferTracking/><RehabComparison/></>}
      <div role="status">{status}</div>
      <div className="workspace">
        <aside><div className="tabs">{['Needs Matt','System','Reviewed'].map((l,i)=><button key={l} aria-pressed={tab===i} onClick={()=>{setTab(i);select(null);notify('')}}>{l} <span>{lists[i].length}</span></button>)}</div>
          {!visible.length&&<p className="empty">No items in this tab</p>}
          {visible.map(item=><button className="row" key={item.name} aria-pressed={active===item} onClick={()=>{select(item.name);if(window.innerWidth<=750)document.querySelector('article')?.scrollIntoView()}}>
            <div className="line"><small>{item.lane}</small><small className={!done&&item.age==='Due today'?'due':''}>{done?'Reviewed':item.age}</small></div>
            <div className="line"><b>{item.name}</b><ChevronRight size={16}/></div>
            <div>{reviewed[item.name]?.label||item.issue}</div>
          </button>)}
        </aside>
        {active?<Detail key={active.name+tab} item={active} auto={tab===1} takeOver={()=>{setManual({...manual,[active.name]:true});select(active.name);setTab(0);notify('Moved to your review queue')}} decision={reviewed[active.name]} save={save}/>:<div className="empty"><CircleCheck size={24}/>{done?'No decisions yet':tab===0?'No decisions needed':'No system tasks'}<button onClick={()=>setTab(lists.findIndex(x=>x.length))}>View {['decisions','system queue','reviewed'][lists.findIndex(x=>x.length)]}</button></div>}
      </div>
    </main>
  </>
}
if (typeof document !== "undefined") createRoot(document.getElementById('root')).render(<Desk/>)
