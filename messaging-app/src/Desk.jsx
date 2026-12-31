// Desk.jsx — the top of every page: its name, what it is for, and its tabs,
// all from app-nav.js. Nothing else: the held-texts button that sat beside the
// Offers heading is on Automation → Scheduled & sent (FollowUpView.jsx).
import React from "react";
import {pageOf} from "./app-nav.js";

export function Workspace({lane,view,go}) {
  const {title,about,tabs,under} = pageOf({lane,view});
  // The offer form has its own heading.
  if (view==="new") return null;
  const tabRow = tabs.length>0 && <nav className="sf-tabs" aria-label={`${title} pages`}>{tabs.map(t=>
    <button type="button" key={t.view} aria-current={t.view===view?"page":t.view===under?"true":undefined} onClick={()=>go({lane,view:t.view})}>{t.label}</button>)}</nav>;
  return <section className="sf-heading">
    <div><h1>{title}</h1>{about && <p className="sf-about">{about}</p>}</div>
    {tabRow}
  </section>;
}
