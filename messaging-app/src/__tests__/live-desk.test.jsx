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
  for(const over of [{contactId:"b"},{address:"246 Main St, Seattle WA"},{updatedAt:ago(2)},{lastActivity:{at:ago(1)}},{needsMatt:{kind:"price"}},{nextFollowUp:{kind:"float"}},{deal:{stage:"closed"}}]){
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
  for(const extra of [{lastActivity:{at:ago(3)}},{nextFollowUp:{kind:"float",at:ago(-1)}},{needsMatt:{kind:"price"}}]){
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
