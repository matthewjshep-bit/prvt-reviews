import React from "react";
import { test, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import OffersHistory from "../OffersHistory.jsx";
import { fileDrafts, priority } from "../desk-model.js";
import { viewFor } from "../offer-tabs.js";

const ago = days => new Date(Date.now()-days*86400000).toISOString();
const draft = {id:"1",contactId:"a",address:"1122 NE 45th St, Seattle WA",createdAt:ago(55),status:"draft"};
const sent = {...draft,id:"2",status:"sent",createdAt:ago(42)};
test("a duplicate stays searchable, with original status and no writes",()=>{
  const [row]=fileDrafts([draft,sent]);
  expect(row.filedWith).toBe("2");
  expect(viewFor("filed").test(row)).toBeTruthy();
  expect(priority(row,false,false)).toBeNull();
  expect(viewFor("all").test(row)).toBe(true);
  expect(row.status).toBe("draft");
  expect(draft.filedWith).toBeUndefined();
});
test("exclude a different agent or house, recent work, human requests and scheduled activity",()=>{
  for(const over of [{contactId:"b"},{address:"246 Main St, Seattle WA"},{updatedAt:ago(2)},{needsMatt:{kind:"price"}},{nextFollowUp:{kind:"float"}},{deal:{stage:"closed"}}]){
    expect(fileDrafts([{...draft,...over},sent])[0].filedWith).toBeUndefined();
  }
});
test("live desk prioritizes open negotiations and follow-up gaps over drafts and skips closed business",()=>{
  const rows=[{...draft,id:"recent",createdAt:ago(1)}, {...sent,id:"neg",status:"countered",contactId:"b"},
    {...sent,id:"late",contactId:"c",nextFollowUp:{kind:"none"}},{...sent,id:"done",status:"passed",contactId:"d"}];
  const html=renderToStaticMarkup(<OffersHistory desk initialOffers={rows}/>);
  expect(html).toContain("Draft archive");
  expect([...html.matchAll(/data-offer-row="([^"]+)"/g)].map(m=>m[1])).toEqual(["neg","late","recent"]);
});

test("active and scheduled drafts stay out of the archive even when created months ago",()=>{
  for(const extra of [{updatedAt:ago(3)},{nextFollowUp:{kind:"float",at:ago(-1)}},{needsMatt:{kind:"price"}}]){
    const [row]=fileDrafts([{...draft,...extra},sent]);
    expect(viewFor("filed").test(row)).toBeFalsy();
    expect(viewFor("draft").test(row)).toBe(true);
  }
});
test("Needs you requests are sorted by deadline and shown before a routine draft",()=>{
  const rows=[draft,{...draft,id:"3",contactId:"c",createdAt:ago(1)},{...draft,id:"4",contactId:"d"}];
  const needs=[{contactId:"a",kind:"price",passAt:ago(-2)},{contactId:"d",kind:"price",passAt:ago(-1)}];
  const html=renderToStaticMarkup(<OffersHistory desk needs={needs} initialOffers={rows}/>);
  expect([...html.matchAll(/data-offer-row="([^"]+)"/g)].map(m=>m[1])).toEqual(["4","1","3"]);
});

test("agent-wide activity does not promote unrelated inventory or bury a property edit",()=>{
  const contactActive={...draft,lastActivity:{at:ago(1)}};
  const [duplicate]=fileDrafts([contactActive,sent]);
  expect(duplicate.filedWith).toBe(sent.id);
  const [old]=fileDrafts([contactActive]);
  expect(viewFor("draft").test(old)).toBe(false);
  const [edited]=fileDrafts([{...contactActive,updatedAt:ago(1)},sent]);
  expect(viewFor("draft").test(edited)).toBe(true);
});
test("automatic work stays on its own tab unless a person is explicitly needed",()=>{
  const waiting={...sent,status:"countered",nextFollowUp:{who:"machine",kind:"queued",at:ago(-1)}};
  expect(priority(waiting,false,true)).toBeNull();
  expect(priority({...waiting,needsMatt:{kind:"yes"}},false,true)).toBe(0);
  expect(viewFor("negotiating").test(waiting)).toBe(true);
  expect(priority({...draft,autoUnderwrite:{held:["review"]}},false,true)).toBeNull();
});

test("one ambiguous agent request links all matching properties and keeps a negotiation visible",()=>{
  const rows=[draft,{...sent,address:"321 Lake St, Seattle WA",status:"countered"}];
  const needs=[{contactId:"a",kind:"price",why:"Review this thread"}];
  const html=renderToStaticMarkup(<OffersHistory desk needs={needs} initialOffers={rows}/>);
  expect(html).toContain("Agent requests · 1");
  expect(html).toContain("2 properties");
  expect(html).toContain('data-offer-row="2"');
  expect(html).not.toContain('data-offer-row="1"');
  expect(html).toContain(draft.address);
  expect(viewFor("automatic").test({...sent,needsMatt:needs[0],nextFollowUp:{who:"machine",kind:"queued"}})).toBe(false);
});
