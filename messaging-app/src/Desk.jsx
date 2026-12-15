import React from "react";
import MessagePreview from "./MessagePreview.jsx";
import {Inbox, CalendarClock, MessagesSquare, FilePenLine, Archive, ChevronRight} from "lucide-react";

const reports = [["flow","Activity"],["line","Pipeline"],["followup","Follow-up"],["lessons","Lessons"]];
const automation = [["advanced","Controls & audit"],["agents","Agent outreach"],["investors","Investor outreach"],["gatekeepers","Gatekeepers"]];
export function Workspace({lane,view,go,luxuryTabs=null}) {
  const tabs = reports.some(([v])=>v===view) ? reports : automation.some(([v])=>v===view) ? automation : [];
  const title = tabs === reports ? "Performance" : tabs === automation ? "Autopilot" :
    view === "deals" ? "Deals" : view === "history" ? (lane==="luxury"?"Sellers":"Offer desk") :
    view === "buyers" ? "Builders" : view === "lots" ? "Lot sourcing" : null;
  if (!title) return null;
  // Luxury: its tabs are the heading (2026-12-15). The crumb and a title that
  // repeated the lit tab were a second and third name for the same page.
  if (lane==="luxury" && luxuryTabs) return <section className="sf-heading">
    <h1 className="sr-only">Luxury {title}</h1>{luxuryTabs}<MessagePreview key={lane} lane={lane}/>
  </section>;
  return <section className="sf-heading">
    <div><div className="sf-kicker">Shep Flips <ChevronRight size={12}/> {lane==="luxury"?"Luxury":lane==="all"?"All lanes":tabs.length?"Operations":"Agent outreach"}</div>
      <h1>{title}</h1></div>
    {tabs.length > 0 ? <div className="sf-tabs">{tabs.map(([v,label])=>
      <button type="button" key={v} aria-pressed={v===view} onClick={()=>go({lane:"agents",view:v})}>{label}</button>)}</div> :
      <MessagePreview key={lane} lane={lane}/>}
  </section>
}

export function Queues({views,rows,view,choose,contactCount=0}) {
  const queues = [
    ["focus","Priority","Open decisions",Inbox],
    ["negotiating","Negotiating","Hot or countered",MessagesSquare],
    ["nofollow","Follow-up","Late or missing",CalendarClock],
    ["draft","Active drafts","Recent or flagged",FilePenLine],
    ["filed","Draft archive","Older or duplicate",Archive],
  ];
  const count = key => rows.filter(views(key).test).length + (key==="focus" ? contactCount : 0);
  return <section className="sf-queues" aria-label="Offer work queues">
    {queues.map(([key,label,hint,Icon])=><button type="button" key={key} aria-pressed={view===key} onClick={()=>choose(key)}>
      <span><Icon size={16}/>{label}</span><b>{count(key)}</b><small>{hint}</small>
    </button>)}
  </section>
}
