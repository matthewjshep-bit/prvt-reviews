// Desk.jsx — the top of every page: its name, what it is for, and its tabs,
// all from app-nav.js.
import React from "react";
import MessagePreview from "./MessagePreview.jsx";
import {LOT_FINDER, pageOf} from "./app-nav.js";
import {Inbox, CalendarClock, MessagesSquare, FilePenLine, Archive} from "lucide-react";

export function Workspace({lane,view,go}) {
  const {title,about,tabs,under} = pageOf({lane,view});
  // The offer form has its own heading.
  if (view==="new") return null;
  const tabRow = tabs.length>0 && <nav className="sf-tabs" aria-label={`${title} pages`}>{tabs.map(t=>
    <button type="button" key={t.view} aria-current={t.view===view?"page":t.view===under?"true":undefined} onClick={()=>go({lane,view:t.view})}>{t.label}</button>)}</nav>;
  const note = about && <p className="sf-about">{about}</p>;
  // Luxury: the tabs are the heading (Matt, 2026-12-15), so its name is for screen readers.
  if (lane==="luxury") return <section className="sf-heading">
    <div><h1 className="sr-only">{title}</h1>{tabRow}{note}</div>
    <div className="sf-aside">
      <button type="button" className="sf-quiet" aria-current={view===LOT_FINDER.view?"page":undefined} onClick={()=>go({lane,view:LOT_FINDER.view})}>{LOT_FINDER.label}</button>
      <MessagePreview lane={lane}/>
    </div>
  </section>;
  return <section className="sf-heading">
    <div><h1>{title}</h1>{note}</div>
    {tabRow}
    {view==="history" && <MessagePreview lane={lane}/>}
  </section>;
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
