import React from "react";
import {it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {renderToStaticMarkup} from "react-dom/server";
import {Preview,when} from "../MessagePreview.jsx";
import {Workspace} from "../Desk.jsx";
const at="2026-12-13T01:10:00Z",now="2026-12-12T23:00:00Z";
const data={counts:{scheduled:23,draft:118},next:at,enabled:true,sendsEnabled:true,show:"scheduled",now,
  rows:[{id:"1",contactId:"abc",contactName:"Avery",at,channel:"sms",kind:"agent_pulse",text:"How did the listing go?"}]};
const render=(props={})=>renderToStaticMarkup(<Preview data={data} {...props}/>);
it("shows the next real message in Pacific time without opening the list",()=>{
  const html=render();
  expect(html).toContain("Dec 12, 5:10 PM PT");
  // One count on the page: the held drafts are inside.
  expect(html).not.toContain("118");
  expect(html.match(/<button/g)).toHaveLength(1);
  expect(html).not.toContain("Avery");
  expect(when(now,at)).toContain("Due");
});
it("separates plans and held messages from scheduled sends",()=>{
  const html=render({show:"scheduled"});
  expect(html).toContain("Earliest 1 of 23");
  expect(html).toContain("How did the listing go?");
  expect(html).toContain("Held drafts <b>118</b>");
  expect(render({show:"draft"})).not.toContain("Avery");
  expect(render({show:"draft",data:{...data,show:"draft",rows:[],counts:{draft:0,scheduled:23}}})).toContain("Nothing is held");
});
it("shows a pause or failed read instead of a false promise",()=>{
  expect(render({data:{...data,enabled:false}})).toContain("Paused");
  expect(render({show:"scheduled",error:true})).toContain("Couldn&#x27;t read the messages");
  expect(render({error:true})).not.toContain("5:10 PM");
});
// 2026-12-30, Matt: "i dont need the scheduled texts section idk what that is".
it("is on no page's heading: the button lives on Automation → Scheduled & sent",()=>{
  for(const [lane,view] of [["agents","history"],["luxury","sellers"],["luxury","buyers"],["luxury","lots"],["agents","book"],["agents","advanced"],["agents","followup"],["agents","flow"],["agents","settings"],["all","deals"]])
    expect(renderToStaticMarkup(<Workspace lane={lane} view={view}/>),view).not.toContain("sf-messages");
  const page=readFileSync(new URL("../FollowUpView.jsx",import.meta.url),"utf8");
  expect(page).toContain('<MessagePreview lane="all" />');
});
it("says owner texts are paused instead of promising a next send",()=>{
  const html=render({lane:"luxury",data:{...data,ownersPaused:true}});
  expect(html).toContain("Owner texts paused");
  expect(html).not.toContain("5:10 PM");
  expect(render({lane:"luxury",show:"scheduled",data:{...data,ownersPaused:true}})).toContain("None go out until Matt turns them back on");
  expect(render({lane:"agents",data:{...data,ownersPaused:true}})).toContain("Scheduled agent texts <b>23</b>");
});
// 2026-12-16 walk (W7): the chip read "Scheduled 13 · Paused" while Automation
// said "Automatic texts are on · 432 scheduled". "Paused" meant the server's
// send switch, and 13 was the agents' lane only.
it("says which texts it counts and why none go out, in Automation's words",()=>{
  const chip=(props)=>render({lane:"agents",...props}).replace(/<section[\s\S]*$/,"");
  expect(chip({})).toContain("Scheduled agent texts <b>23</b>");
  expect(render({lane:"luxury"})).toContain("Scheduled luxury texts <b>23</b>");
  expect(chip({})).toContain("Automation counts every lane together");
  const off=chip({data:{...data,sendsEnabled:false}});
  expect(off).toContain("Sending off");
  expect(off).not.toContain("Paused");
  expect(render({lane:"agents",show:"scheduled",data:{...data,sendsEnabled:false}})).toContain("Sending is switched off on the server, so none of these go out.");
  const paused=chip({data:{...data,enabled:false}});
  expect(paused).toContain("Paused");
  expect(render({lane:"agents",show:"scheduled",data:{...data,enabled:false}})).toContain("Automatic texts are paused, so none of these go out.");
});

it("counts only replies in the filtered draft list",()=>{
  const html=render({show:"replies",data:{...data,show:"replies",held:{replies:4,machine:114}}});
  expect(html).toContain("Replies to people 4");
  expect(html).toContain("Latest 1 of 4");
});

it("labels held agent deal signals without suggesting a binding acceptance",()=>{
  const html=render({show:"replies",data:{...data,show:"replies",held:{replies:1},rows:[{...data.rows[0],signal:"acceptance"}]}});
  expect(html).toContain("Deal signals 1");
  expect(html).toContain("Possible acceptance");
  expect(html).toContain("latest conversation");
});

it("shows queue navigation for older drafts",()=>{
  const html=render({show:"draft",offset:20,data:{...data,show:"draft",more:true,offset:20,size:20}});
  expect(html).toContain("Page 2 of 6");
  expect(html).toContain("Previous");
  expect(html).toContain("Next");
});

it("distinguishes the luxury and regular acquisition queues",()=>{
  const luxury=render({lane:"luxury",show:"scheduled"});
  expect(luxury).toContain("Luxury messages");
  expect(render({lane:"agents",show:"scheduled"})).toContain("Agent messages");
});

// 2026-12-16 (DAY-14): pointing at the picked tab painted it pale under white
// words, because the hover rule outranked the picked one.
it("keeps the picked tab readable under the pointer",async()=>{
  const {readFileSync}=await import("node:fs");
  const css=readFileSync(new URL("../desk.css",import.meta.url),"utf8");
  expect(css).toContain(".sf-preview button:not([aria-pressed=true]):hover");
  expect(css).not.toContain(".sf-preview button:hover");
});
