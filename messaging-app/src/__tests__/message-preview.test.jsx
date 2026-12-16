import React from "react";
import {it,expect} from "vitest";
import {renderToStaticMarkup} from "react-dom/server";
import {Preview,when} from "../MessagePreview.jsx";
import {defaultSortFor} from "../offer-tabs.js";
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
  expect(defaultSortFor("automatic").key).toBe("next");
});
it("shows a pause or failed read instead of a false promise",()=>{
  expect(render({data:{...data,enabled:false}})).toContain("Paused");
  expect(render({show:"scheduled",error:true})).toContain("Couldn&#x27;t read the messages");
  expect(render({error:true})).not.toContain("5:10 PM");
});
it("shows what is about to send on Offers and Luxury, and nowhere else",()=>{
  for(const view of ["buyers","lots","history"]) expect(renderToStaticMarkup(<Workspace lane="luxury" view={view}/>)).toContain("sf-messages");
  expect(renderToStaticMarkup(<Workspace lane="agents" view="history"/>)).toContain("sf-messages");
  for(const view of ["book","advanced","flow","settings"]) expect(renderToStaticMarkup(<Workspace lane="agents" view={view}/>)).not.toContain("sf-messages");
  expect(renderToStaticMarkup(<Workspace lane="all" view="deals"/>)).not.toContain("sf-messages");
});
it("says owner texts are paused instead of promising a next send",()=>{
  const html=render({lane:"luxury",data:{...data,ownersPaused:true}});
  expect(html).toContain("Owner texts paused");
  expect(html).not.toContain("5:10 PM");
  expect(render({lane:"luxury",show:"scheduled",data:{...data,ownersPaused:true}})).toContain("None go out until Matt turns them back on");
  expect(render({lane:"agents",data:{...data,ownersPaused:true}})).toContain("Scheduled <b>23</b>");
});
it("counts only replies in the filtered draft list",()=>{
  const html=render({show:"replies",data:{...data,show:"replies",held:{replies:4,machine:114}}});
  expect(html).toContain("Replies to people 4");
  expect(html).toContain("Latest 1 of 4");
});

it("keeps current failed and pending letters visible without duplicating replaced offers",async()=>{
  const {viewFor}=await import("../offer-tabs.js");
  const letters=viewFor("letters").test;
  expect(letters({autoSendPending:{at:now}})).toBe(true);
  expect(letters({sends:[{results:{email:{ok:false}}}]})).toBe(true);
  expect(letters({supersededBy:"new",paperHeld:{at:now}})).toBe(false);
  expect(letters({status:"draft"})).toBe(false);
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
